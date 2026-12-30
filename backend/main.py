"""
FastAPI backend: NeuralFoil analyses (cached in performance_cache), airfoil uploads and the public coordinates API.
"""
from fastapi import FastAPI, HTTPException, Depends, Header, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any
from collections import Counter
import math
import time
import uuid
from datetime import datetime, timedelta, timezone
from supabase import create_client, Client

from config import settings
from utils import (
    generate_condition_hash,
    validate_monotonic,
    calculate_properties,
    calculate_area_coefficient,
    orient_airfoil_surfaces,
    deflect_trailing_edge_flap,
    selig_loop,
)
from airfoil_analysis import analyze_airfoil
from bezier_fitting import BezierFitter

app = FastAPI(
    title="Airfoil Analysis API",
    description="API for submitting airfoil analysis jobs",
    version="1.0.0"
)

# Initialize Supabase client
supabase: Optional[Client] = None
if settings.SUPABASE_URL and settings.SUPABASE_SERVICE_KEY:
    supabase = create_client(settings.SUPABASE_URL, settings.SUPABASE_SERVICE_KEY)

# CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def require_user(authorization: str = Header(default="")) -> str:
    """Allow only signed-in users. Returns the user id."""
    if not supabase or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Sign in required")
    try:
        user = supabase.auth.get_user(authorization.removeprefix("Bearer ")).user
    except Exception:
        user = None
    if not user:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    return user.id


PUBLIC_API_LIMIT = 60  # requests per minute, per client IP
UPLOADS_PER_DAY = 4  # airfoils per account per rolling 24 hours (admins are exempt)
TRANSIENT_MAX_ANGLES = 200  # angles of attack per transient analysis request
# The control-surface page's default range at its minimum 0.1 deg step is 201 angles, and real users run it
ANALYSIS_MAX_ANGLES = 300  # angles of attack per catalog or control-surface analysis request
TRANSIENT_MAX_POINTS = 1000  # coordinate points per surface per transient analysis request
_rate_window = 0
_rate_hits: Counter = Counter()


# async on purpose: it runs on the event loop, so the counters need no lock
async def rate_limit(request: Request) -> None:
    """Cap public API calls per client IP per minute."""
    # shortcut: counts live in this one process and the forwarded IP can be faked;
    # move to a shared store (Redis) or API keys if the backend runs more than one instance or gets abused.
    global _rate_window
    now = time.time()
    window = int(now // 60)
    if window != _rate_window:
        _rate_window = window
        _rate_hits.clear()
    forwarded = request.headers.get("x-forwarded-for", "")
    ip = forwarded.split(",")[0].strip() or (request.client.host if request.client else "unknown")
    _rate_hits[ip] += 1
    if _rate_hits[ip] > PUBLIC_API_LIMIT:
        raise HTTPException(
            status_code=429,
            detail=f"Rate limit exceeded: {PUBLIC_API_LIMIT} requests per minute",
            headers={"Retry-After": str(60 - int(now % 60))},
        )


def check_alpha_range(start: float, end: float, step: float, max_angles: int) -> None:
    """Refuse an alpha range that is invalid or has too many angles, before anything is run."""
    if start >= end:
        raise HTTPException(status_code=400, detail="alpha_start must be less than alpha_end")
    if step <= 0:
        raise HTTPException(status_code=400, detail="alpha_step must be positive")
    steps = (end - start) / step
    # a tiny step or a huge range overflows to inf, which int() below cannot convert
    if not all(map(math.isfinite, (start, end, step, steps))):
        raise HTTPException(status_code=400, detail="Alpha range is not finite or has too many angles")
    # same count as angleCount in frontend/utils/airfoilDesigner.ts
    angles = int(steps + 1e-9) + 1
    if angles > max_angles:
        raise HTTPException(
            status_code=400,
            detail=f"That is {angles} angles of attack; at most {max_angles} per request"
        )


# Request/Response Models
class AnalysisConditions(BaseModel):
    """Flow conditions for analysis"""
    Re: float = Field(..., description="Reynolds number")
    Mach: float = Field(default=0.0, description="Mach number")
    alpha_range: List[float] = Field(..., min_items=3, max_items=3, description="Alpha range: [start, end, step]")
    n_crit: Optional[float] = Field(default=None, description="Critical N factor")
    control_surface_fraction: Optional[float] = Field(default=0.0, description="Control surface fraction")
    control_surface_deflection: Optional[float] = Field(default=0.0, description="Control surface deflection")


class AnalysisRequest(BaseModel):
    """Request for airfoil analysis (single or multiple)"""
    airfoil_ids: List[str] = Field(..., min_items=1, description="List of airfoil UUIDs (1 for single, 2+ for comparison)")
    conditions: AnalysisConditions


class AnalysisResponse(BaseModel):
    """Analysis results: one airfoil's polar, or polars keyed by airfoil name"""
    cached: bool
    results: Optional[Dict[str, Any]] = None


# Airfoil Upload Models

class CoordinatePair(BaseModel):
    """A single x, y coordinate pair"""
    x: float = Field(..., description="X coordinate")
    y: float = Field(..., description="Y coordinate")


class AirfoilValidationRequest(BaseModel):
    """Request to validate airfoil coordinates"""
    name: str = Field(..., min_length=1, description="Airfoil name")
    upper_surface: List[CoordinatePair] = Field(..., description="Upper surface coordinates")
    lower_surface: List[CoordinatePair] = Field(..., description="Lower surface coordinates")


class AirfoilValidationResponse(BaseModel):
    """Response containing validation status and calculated properties"""
    valid: bool
    errors: Optional[List[str]] = None
    calculated_properties: Optional[Dict[str, Any]] = None


class RecalculateGeometryRequest(BaseModel):
    """Request to recalculate geometric properties from coordinates"""
    upper_surface: List[CoordinatePair] = Field(..., description="Upper surface coordinates")
    lower_surface: List[CoordinatePair] = Field(..., description="Lower surface coordinates")


class RecalculateGeometryResponse(BaseModel):
    """Response with recalculated geometric properties"""
    success: bool
    calculated_properties: Optional[Dict[str, Any]] = None
    error: Optional[str] = None


class AirfoilCreateRequest(BaseModel):
    """Request to create a new airfoil"""
    # lower-case and address-safe: Netlify lower-cases paths, so other names break the airfoil page
    name: str = Field(..., pattern=r"^[a-z0-9._-]+$", description="Normalized airfoil name (alphanumeric only)")
    # same rule as validateNameFormat in frontend/composables/useAirfoilUpload.ts
    display_name: Optional[str] = Field(None, pattern=r"^[A-Za-z0-9 ._-]+$", description="Display name (letters, digits, spaces, hyphens, underscores, periods; defaults to name if not provided)")
    description: Optional[str] = None
    upper_surface: List[CoordinatePair] = Field(..., description="Upper surface coordinates")
    lower_surface: List[CoordinatePair] = Field(..., description="Lower surface coordinates")
    source_url: Optional[str] = None
    category: Optional[str] = Field(None, description="Category ID or name")


class AirfoilCreateResponse(BaseModel):
    """Response from airfoil creation"""
    success: bool
    airfoil_id: Optional[str] = None
    slug: Optional[str] = None
    error: Optional[str] = None


# Control Surface Analysis Models

class FlapConfiguration(BaseModel):
    """Configuration for a trailing edge flap"""
    deflection: float = Field(..., description="Deflection angle in degrees (downwards-positive)")
    hinge_point: float = Field(default=0.75, ge=0.5, le=0.9, description="Hinge location as fraction of chord")


class TransientAnalysisRequest(BaseModel):
    """Request for transient airfoil analysis (no caching, no database lookup)"""
    upper_x: List[float] = Field(..., description="Upper surface X coordinates")
    upper_y: List[float] = Field(..., description="Upper surface Y coordinates")
    lower_x: List[float] = Field(..., description="Lower surface X coordinates")
    lower_y: List[float] = Field(..., description="Lower surface Y coordinates")
    reynolds: float = Field(..., description="Reynolds number")
    mach: float = Field(default=0.0, description="Mach number")
    alpha_start: float = Field(..., description="Alpha start (degrees)")
    alpha_end: float = Field(..., description="Alpha end (degrees)")
    alpha_step: float = Field(..., description="Alpha step (degrees)")
    n_crit: float = Field(default=9.0, description="Critical N-factor")
    airfoil_name: str = Field(default="Custom Airfoil", description="Display name for the airfoil")


class ControlSurfaceAnalysisRequest(BaseModel):
    """Request for control surface analysis"""
    airfoil_id: str = Field(..., description="Airfoil UUID")
    conditions: AnalysisConditions
    flap_configs: List[FlapConfiguration] = Field(..., min_items=1, max_items=3, description="List of flap configurations (1-3)")


class ControlSurfaceResult(BaseModel):
    """Result for a single flap configuration"""
    deflection: float
    hinge_point: float
    geometry: Dict[str, Any] = Field(..., description="Deflected coordinates (x, y arrays)")
    performance: Dict[str, Any] = Field(..., description="Performance data (alpha, CL, CD, CM arrays)")


class ControlSurfaceAnalysisResponse(BaseModel):
    """Response from control surface analysis"""
    original_airfoil_id: str
    results: List[ControlSurfaceResult] = Field(..., description="Results for each flap configuration")


# Bezier Curve Fitting Models

class BezierFitRequest(BaseModel):
    """Request for Bezier curve fitting"""
    upper_x: List[float] = Field(..., description="Upper surface X coordinates")
    upper_y: List[float] = Field(..., description="Upper surface Y coordinates")
    lower_x: List[float] = Field(..., description="Lower surface X coordinates")
    lower_y: List[float] = Field(..., description="Lower surface Y coordinates")
    order: int = Field(default=6, ge=3, le=10, description="Bezier curve order (3-10)")


class BezierPoints(BaseModel):
    """Control points or fitted curve points of one surface"""
    x: List[float]
    y: List[float]


class BezierFitResponse(BaseModel):
    """Response containing Bezier fit results"""
    upper_control_points: BezierPoints
    lower_control_points: BezierPoints
    upper_curve: BezierPoints
    lower_curve: BezierPoints
    order: int
    upper_max_error_pct: float = Field(..., description="Max deviation from data as % of chord, upper surface")
    lower_max_error_pct: float = Field(..., description="Max deviation from data as % of chord, lower surface")


@app.get("/")
async def root():
    """Health check endpoint"""
    return {"message": "Airfoil Analysis API", "version": "1.0.0"}


@app.get("/health", status_code=200)
@app.head("/health", status_code=200)
async def health():
    """Health check endpoint for monitoring services like Uptime Robot"""
    return {"status": "healthy"}


@app.get("/api/v1/airfoils/{name_or_id}/coordinates", dependencies=[Depends(rate_limit)])
def get_airfoil_coordinates(name_or_id: str):
    """
    Public API: an airfoil's coordinates as JSON.

    `name_or_id` is the airfoil's name as used in its page address (e.g. `naca2412`) or its ID.
    `coordinates` is a list of [x, y] points in Selig order: upper trailing edge,
    round the nose, to the lower trailing edge.
    """
    if not supabase:
        raise HTTPException(status_code=503, detail="Database connection not configured")
    try:
        column, value = "id", str(uuid.UUID(name_or_id))
    except ValueError:
        column, value = "name", name_or_id.lower()

    rows = supabase.table('airfoils').select(
        'id, name, upper_x_coordinates, upper_y_coordinates, lower_x_coordinates, lower_y_coordinates'
    ).eq(column, value).limit(1).execute().data
    airfoil = rows[0] if rows else None
    if not airfoil or not all(airfoil[f'{s}_{a}_coordinates'] for s in ('upper', 'lower') for a in ('x', 'y')):
        raise HTTPException(status_code=404, detail=f"No airfoil coordinates found for '{name_or_id}'")

    return {
        "id": airfoil['id'],
        "name": airfoil['name'],
        "coordinates": selig_loop(
            list(zip(airfoil['upper_x_coordinates'], airfoil['upper_y_coordinates'])),
            list(zip(airfoil['lower_x_coordinates'], airfoil['lower_y_coordinates'])),
        ),
    }


IN_FILTER_CHUNK = 100  # .in_() values travel in the URL; ~400 sha256 hashes in one URL is rejected by Supabase


def select_in(table: str, columns: str, column: str, values: list) -> list:
    """Run select(columns).in_(column, values) in chunks and return all rows."""
    rows = []
    for i in range(0, len(values), IN_FILTER_CHUNK):
        rows += supabase.table(table).select(columns).in_(column, values[i:i + IN_FILTER_CHUNK]).execute().data or []
    return rows


@app.post("/api/analyze", response_model=AnalysisResponse, dependencies=[Depends(rate_limit)])
def analyze(request: AnalysisRequest):
    """
    Analyze 1..N airfoils: cached results are returned, the rest are run and cached.
    One id returns its polar itself; 2+ ids return polars keyed by airfoil name.
    """
    check_alpha_range(*request.conditions.alpha_range, ANALYSIS_MAX_ANGLES)
    single = len(request.airfoil_ids) == 1
    if not supabase:
        raise HTTPException(
            status_code=500,
            detail="Supabase client not configured. Please set SUPABASE_URL and SUPABASE_SERVICE_KEY in environment variables."
        )

    try:
        # Names only here: coordinates are fetched below for cache misses alone
        airfoil_rows = select_in('airfoils', 'id, name', 'id', request.airfoil_ids)

        if not airfoil_rows:
            # 500 for one id: the status the old single-airfoil path returned
            raise HTTPException(status_code=500 if single else 404, detail="No airfoils found with the provided IDs")

        airfoil_map = {airfoil['id']: airfoil for airfoil in airfoil_rows}
        missing_ids = set(request.airfoil_ids) - set(airfoil_map)
        if missing_ids:
            raise HTTPException(
                status_code=404,
                detail=f"Airfoils with IDs {list(missing_ids)} not found"
            )

        # airfoil_id -> (airfoil_name, cond_hash)
        airfoil_hash_map = {
            airfoil_id: (
                airfoil_map[airfoil_id].get('name', f'Airfoil_{airfoil_id[:8]}'),
                generate_condition_hash(request.conditions, airfoil_id),
            )
            for airfoil_id in request.airfoil_ids
        }

        # One cache query for all airfoils
        cache_lookup = {}  # airfoil_id -> cached_outputs
        try:
            # The hash includes the airfoil id, so querying by hash returns only this condition's rows
            # (querying by airfoil_id pulled every cached condition and hit PostgREST's 1000-row cap)
            cache_rows_found = select_in(
                'performance_cache', 'airfoil_id, cond_hash, outputs',
                'cond_hash', [cond_hash for _, cond_hash in airfoil_hash_map.values()],
            )

            expected_pairs = {(airfoil_id, cond_hash) for airfoil_id, (_, cond_hash) in airfoil_hash_map.items()}
            for cached_item in cache_rows_found:
                if (cached_item['airfoil_id'], cached_item['cond_hash']) in expected_pairs:
                    cache_lookup[cached_item['airfoil_id']] = cached_item['outputs']
        except Exception as cache_error:
            print(f"Batch cache lookup failed: {cache_error}")
            # Continue with empty cache_lookup - will run all analyses

        missed_ids = [i for i in request.airfoil_ids if i not in cache_lookup]
        if missed_ids:
            coords_rows = select_in(
                'airfoils', 'id, upper_x_coordinates, upper_y_coordinates, lower_x_coordinates, lower_y_coordinates',
                'id', missed_ids,
            )
            airfoil_map = {airfoil['id']: airfoil for airfoil in coords_rows}

        comparison_results = {}
        cache_rows = []
        n_crit = request.conditions.n_crit if request.conditions.n_crit is not None else 9.0

        for airfoil_id in request.airfoil_ids:
            airfoil_name, cond_hash = airfoil_hash_map[airfoil_id]
            if airfoil_id in cache_lookup:
                comparison_results[airfoil_name] = cache_lookup[airfoil_id]
                continue

            airfoil_data = airfoil_map[airfoil_id]
            analysis_results = analyze_airfoil(
                upper_x_coords=airfoil_data['upper_x_coordinates'],
                upper_y_coords=airfoil_data['upper_y_coordinates'],
                lower_x_coords=airfoil_data['lower_x_coordinates'],
                lower_y_coords=airfoil_data['lower_y_coordinates'],
                reynolds_number=request.conditions.Re,
                mach_number=request.conditions.Mach,
                alpha_range=request.conditions.alpha_range,
                n_crit=n_crit,
                airfoil_name=airfoil_name
            )
            comparison_results[airfoil_name] = analysis_results
            cache_rows.append({
                'airfoil_id': airfoil_id,
                'cond_hash': cond_hash,
                'inputs': request.conditions.model_dump(),
                'outputs': analysis_results
            })

        # One write for all new results: a round trip per row cost ~0.1 s each.
        # Skip rows another request saved meanwhile, so one conflict does not lose the batch.
        if cache_rows:
            try:
                supabase.table('performance_cache').upsert(
                    cache_rows, on_conflict='airfoil_id,cond_hash', ignore_duplicates=True
                ).execute()
            except Exception as e:
                print(f"Failed to cache {len(cache_rows)} results: {e}")

        return AnalysisResponse(
            cached=False,
            results=next(iter(comparison_results.values())) if single else comparison_results
        )

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=f"Error running {'' if single else 'comparison '}analysis: {str(e)}"
        )


# Airfoil Upload Helper Functions

def calculate_airfoil_properties(upper_surface: List[CoordinatePair], lower_surface: List[CoordinatePair]) -> Dict[str, Any]:
    """Geometric properties and coordinate arrays, keyed as the airfoils table columns."""
    # AeroSandbox expects a closed wrap: TE -> LE (upper) then LE -> TE (lower).
    # Uploads may store both surfaces LE -> TE (Lednicer); normalize before combining.
    upper, lower = orient_airfoil_surfaces([(p.x, p.y) for p in upper_surface], [(p.x, p.y) for p in lower_surface])

    all_x = [p[0] for p in upper] + [p[0] for p in lower]
    all_y = [p[1] for p in upper] + [p[1] for p in lower]

    return {
        **calculate_properties(all_x, all_y),
        'area_coefficient': calculate_area_coefficient(all_x, all_y),
        'upper_surface_nodes': len(upper),
        'lower_surface_nodes': len(lower),
        'upper_x_coordinates': [p[0] for p in upper],
        'upper_y_coordinates': [p[1] for p in upper],
        'lower_x_coordinates': [p[0] for p in lower],
        'lower_y_coordinates': [p[1] for p in lower],
    }


# Airfoil Upload Endpoints

@app.post("/api/airfoils/validate", response_model=AirfoilValidationResponse)
def validate_airfoil(request: AirfoilValidationRequest):
    """
    Validate airfoil coordinates and calculate geometric properties.
    """
    try:
        errors = []
        # Check name uniqueness
        if supabase:
            try:
                name_check = supabase.table('airfoils').select('id').eq('name', request.name).execute()
                if name_check.data and len(name_check.data) > 0:
                    errors.append(f"Airfoil name '{request.name}' already exists")
            except Exception as e:
                # Log error but don't fail - proceed with validation
                print(f"Name uniqueness check failed: {e}")
                pass
        
        # Validate point counts
        if len(request.upper_surface) == 0:
            errors.append("Upper surface requires at least 1 coordinate pair")
        if len(request.lower_surface) == 0:
            errors.append("Lower surface requires at least 1 coordinate pair")
        
        # Validate maximum point counts
        MAX_POINTS = 200
        if len(request.upper_surface) > MAX_POINTS:
            errors.append(f"Upper surface cannot exceed {MAX_POINTS} points (currently {len(request.upper_surface)})")
        if len(request.lower_surface) > MAX_POINTS:
            errors.append(f"Lower surface cannot exceed {MAX_POINTS} points (currently {len(request.lower_surface)})")
        
        # Validate monotonic x-coordinates (a repeated point fails too)
        for label, surface in (("Upper", request.upper_surface), ("Lower", request.lower_surface)):
            is_valid, msg = validate_monotonic([p.x for p in surface])
            if not is_valid:
                errors.append(f"{label} surface: {msg}")

        if errors:
            return AirfoilValidationResponse(valid=False, errors=errors)
        
        # Calculate geometric properties using helper function
        calculated_properties = calculate_airfoil_properties(request.upper_surface, request.lower_surface)
        
        return AirfoilValidationResponse(valid=True, calculated_properties=calculated_properties)
        
    except Exception as e:
        return AirfoilValidationResponse(
            valid=False,
            errors=[f"Validation error: {str(e)}"]
        )


@app.post("/api/airfoils/recalculate-geometry", response_model=RecalculateGeometryResponse)
def recalculate_geometry(request: RecalculateGeometryRequest):
    """
    Recalculate geometric properties from coordinates via AeroSandbox.
    Does not check name uniqueness; intended for updating existing airfoils.
    """
    try:
        if len(request.upper_surface) < 2 or len(request.lower_surface) < 2:
            return RecalculateGeometryResponse(
                success=False,
                error="Upper and lower surfaces each require at least 2 points",
            )

        calculated_properties = calculate_airfoil_properties(
            request.upper_surface,
            request.lower_surface,
        )
        return RecalculateGeometryResponse(
            success=True,
            calculated_properties=calculated_properties,
        )
    except Exception as e:
        return RecalculateGeometryResponse(
            success=False,
            error=f"Geometry recalculation failed: {str(e)}",
        )


@app.delete("/api/account")
def delete_account(user_id: str = Depends(require_user)):
    """Delete the caller's own auth account; the id comes only from the verified token."""
    try:
        supabase.auth.admin.delete_user(user_id)
    except Exception as e:
        print(f"Account deletion failed for {user_id}: {e}")
        raise HTTPException(status_code=500, detail="Could not delete account")
    return {"success": True}


@app.delete("/api/airfoils/{airfoil_id}")
def delete_own_airfoil(airfoil_id: uuid.UUID, user_id: str = Depends(require_user)):
    """Delete an airfoil the caller uploaded. Ownership comes from the uploader record, never from the request."""
    owned = supabase.table('airfoil_uploads').select('airfoil_id').eq(
        'airfoil_id', str(airfoil_id)
    ).eq('user_id', user_id).execute().data
    if not owned:
        raise HTTPException(status_code=404, detail="Airfoil not found among your uploads")
    try:
        # The uploader record and cached analyses go with it (ON DELETE CASCADE)
        supabase.table('airfoils').delete().eq('id', str(airfoil_id)).execute()
    except Exception as e:
        print(f"Airfoil deletion failed for {airfoil_id}: {e}")
        raise HTTPException(status_code=500, detail="Could not delete airfoil")
    return {"success": True}


@app.post("/api/airfoils/create", response_model=AirfoilCreateResponse)
def create_airfoil(request: AirfoilCreateRequest, user_id: str = Depends(require_user)):
    """
    Create a new airfoil in the database.
    """
    try:
        # Daily cap per account, counted from the uploader records written below.
        # shortcut: count-then-insert, so uploads sent at the same instant can slip one past the cap;
        # move the check into the database if that is ever abused.
        since = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
        recent = supabase.table('airfoil_uploads').select('airfoil_id', count='exact').eq(
            'user_id', user_id
        ).gte('created_at', since).execute().count or 0
        if recent >= UPLOADS_PER_DAY and not supabase.table('admins').select('user_id').eq('user_id', user_id).execute().data:
            return AirfoilCreateResponse(
                success=False,
                error=f"Sorry, to prevent spam, we've limited uploads to {UPLOADS_PER_DAY} per day."
            )

        # Validate first
        validation_request = AirfoilValidationRequest(
            name=request.name,
            upper_surface=request.upper_surface,
            lower_surface=request.lower_surface,
        )
        validation = validate_airfoil(validation_request)
        if not validation.valid:
            return AirfoilCreateResponse(
                success=False,
                error="; ".join(validation.errors or ["Validation failed"])
            )

        # Prepare data for insertion
        airfoil_id = str(uuid.uuid4())
        # Normalized name is already alphanumeric only, so no need to replace spaces
        file_path = f"airfoils/{request.name}.dat"
        
        # Handle category - if it's a UUID, fetch the category name, otherwise use as-is
        category_value = None
        if request.category:
            # Check if it's a UUID (category ID)
            try:
                uuid.UUID(request.category)  # Validate UUID format
                # Fetch category name from database
                category_response = supabase.table('categories').select('name').eq('id', request.category).single().execute()
                if category_response.data:
                    category_value = category_response.data.get('name')
            except ValueError:
                # Not a UUID, use as category name directly
                category_value = request.category
        
        airfoil_data = {
            'id': airfoil_id,
            'name': request.name,  # Normalized name (alphanumeric only)
            'display_name': request.display_name or request.name,  # Use display_name if provided, otherwise fallback to name
            'description': request.description,
            'source_url': request.source_url,
            'file_path': file_path,
            **validation.calculated_properties,
        }
        
        # Add category if provided
        if category_value:
            airfoil_data['category'] = category_value
        
        # Insert into database
        response = supabase.table('airfoils').insert(airfoil_data).execute()
        if response.data:
            # Record who uploaded it, for moderation. Never fail the upload over this.
            try:
                supabase.table('airfoil_uploads').insert({'airfoil_id': airfoil_id, 'user_id': user_id}).execute()
            except Exception as e:
                print(f"Failed to record uploader: {e}")
            # Use the actual name as the slug (will be URL-encoded by frontend)
            slug = request.name
            return AirfoilCreateResponse(
                success=True,
                airfoil_id=airfoil_id,
                slug=slug
            )
        else:
            return AirfoilCreateResponse(
                success=False,
                error="Failed to insert airfoil into database"
            )
        
    except Exception as e:
        return AirfoilCreateResponse(
            success=False,
            error=f"Error creating airfoil: {str(e)}"
        )


# Control Surface Analysis Endpoint

@app.post("/api/control-surface/analyze", response_model=ControlSurfaceAnalysisResponse, dependencies=[Depends(rate_limit)])
def analyze_control_surface(request: ControlSurfaceAnalysisRequest):
    """
    Analyze airfoil with trailing edge flap deflections.
    For each flap configuration, checks cache first, then generates deflected geometry
    and runs analysis if needed.
    """
    check_alpha_range(*request.conditions.alpha_range, ANALYSIS_MAX_ANGLES)
    try:
        if not supabase:
            raise HTTPException(
                status_code=500,
                detail="Supabase client not configured"
            )
        
        # Fetch original airfoil coordinates
        airfoil_response = supabase.table('airfoils').select(
            'id, name, upper_x_coordinates, upper_y_coordinates, lower_x_coordinates, lower_y_coordinates'
        ).eq('id', request.airfoil_id).single().execute()
        
        if not airfoil_response.data:
            raise HTTPException(status_code=404, detail=f"Airfoil with ID {request.airfoil_id} not found")
        
        airfoil_data = airfoil_response.data
        original_upper_x = airfoil_data['upper_x_coordinates']
        original_upper_y = airfoil_data['upper_y_coordinates']
        original_lower_x = airfoil_data['lower_x_coordinates']
        original_lower_y = airfoil_data['lower_y_coordinates']
        airfoil_name = airfoil_data.get('name', 'Airfoil')
        
        # Combine original coordinates for deflection
        original_x = original_upper_x + original_lower_x
        original_y = original_upper_y + original_lower_y
        
        results = []
        
        # Process each flap configuration
        for flap_config in request.flap_configs:
            deflection = flap_config.deflection
            hinge_point = flap_config.hinge_point
            
            # When deflection is 0, use control_surface_fraction = 0 (hinge point doesn't matter)
            flap_fraction_for_hash = 0.0 if deflection == 0 else hinge_point
            
            # Generate hash including flap parameters
            cond_hash = generate_condition_hash(
                request.conditions,
                request.airfoil_id,
                flap_fraction=flap_fraction_for_hash,
                deflection=deflection
            )
            
            # Check cache first
            cached_result = None
            try:
                cache_response = supabase.table('performance_cache').select('*').eq(
                    'airfoil_id', request.airfoil_id
                ).eq('cond_hash', cond_hash).execute()
                
                if cache_response.data and len(cache_response.data) > 0:
                    cached_result = cache_response.data[0]
            except Exception as cache_error:
                print(f"Cache lookup failed: {cache_error}")
            
            if cached_result:
                # Use cached performance data
                performance_data = cached_result['outputs']
                
                # Need to regenerate geometry for cached results
                if deflection == 0:
                    # Original airfoil - use original coordinates
                    deflected_x = original_x
                    deflected_y = original_y
                else:
                    # Regenerate deflected geometry
                    deflected_coords = deflect_trailing_edge_flap(
                        original_x, original_y, deflection, hinge_point
                    )
                    deflected_x = deflected_coords['x']
                    deflected_y = deflected_coords['y']
                
                # Split back into upper and lower
                # Find leading edge (minimum x)
                min_x_idx = deflected_x.index(min(deflected_x))
                upper_x = deflected_x[:min_x_idx + 1]
                upper_y = deflected_y[:min_x_idx + 1]
                lower_x = deflected_x[min_x_idx + 1:]
                lower_y = deflected_y[min_x_idx + 1:]
                
                geometry = {
                    'upper_x': upper_x,
                    'upper_y': upper_y,
                    'lower_x': lower_x,
                    'lower_y': lower_y,
                }
            else:
                # Cache miss - need to deflect and analyze
                if deflection == 0:
                    # Original airfoil - use original coordinates
                    deflected_x = original_x
                    deflected_y = original_y
                    upper_x = original_upper_x
                    upper_y = original_upper_y
                    lower_x = original_lower_x
                    lower_y = original_lower_y
                else:
                    # Deflect the airfoil
                    deflected_coords = deflect_trailing_edge_flap(
                        original_x, original_y, deflection, hinge_point
                    )
                    deflected_x = deflected_coords['x']
                    deflected_y = deflected_coords['y']
                    
                    # Split back into upper and lower surfaces
                    # Find leading edge (minimum x)
                    min_x_idx = deflected_x.index(min(deflected_x))
                    upper_x = deflected_x[:min_x_idx + 1]
                    upper_y = deflected_y[:min_x_idx + 1]
                    lower_x = deflected_x[min_x_idx + 1:]
                    lower_y = deflected_y[min_x_idx + 1:]
                
                geometry = {
                    'upper_x': upper_x,
                    'upper_y': upper_y,
                    'lower_x': lower_x,
                    'lower_y': lower_y,
                }
                
                # Run analysis with deflected coordinates
                performance_data = analyze_airfoil(
                    upper_x_coords=upper_x,
                    upper_y_coords=upper_y,
                    lower_x_coords=lower_x,
                    lower_y_coords=lower_y,
                    reynolds_number=request.conditions.Re,
                    mach_number=request.conditions.Mach,
                    alpha_range=request.conditions.alpha_range,
                    n_crit=request.conditions.n_crit if request.conditions.n_crit is not None else 9.0,
                    airfoil_name=airfoil_name
                )
                
                # Cache the results
                try:
                    cache_data = {
                        'airfoil_id': request.airfoil_id,
                        'cond_hash': cond_hash,
                        'inputs': {
                            **request.conditions.model_dump(),
                            'flap_fraction': flap_fraction_for_hash,  # Use 0 when deflection is 0
                            'deflection': deflection
                        },
                        'outputs': performance_data
                    }
                    supabase.table('performance_cache').insert(cache_data).execute()
                except Exception as cache_error:
                    print(f"Failed to cache results: {cache_error}")
            
            results.append(ControlSurfaceResult(
                deflection=deflection,
                hinge_point=hinge_point,
                geometry=geometry,
                performance=performance_data
            ))
        
        return ControlSurfaceAnalysisResponse(
            original_airfoil_id=request.airfoil_id,
            results=results
        )
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=f"Error analyzing control surface: {str(e)}"
        )


@app.post("/api/analyze-transient", dependencies=[Depends(rate_limit)])
def analyze_transient(request: TransientAnalysisRequest):
    """
    Analyze transient airfoil coordinates directly (no caching, no database lookup).
    This unified endpoint is for CST, NACA, or any custom airfoil that shouldn't be cached.
    """
    try:
        # Validate coordinate arrays
        if len(request.upper_x) != len(request.upper_y):
            raise HTTPException(
                status_code=400,
                detail="Upper X and Y coordinate arrays must have the same length"
            )
        if len(request.lower_x) != len(request.lower_y):
            raise HTTPException(
                status_code=400,
                detail="Lower X and Y coordinate arrays must have the same length"
            )
        if len(request.upper_x) < 2 or len(request.lower_x) < 2:
            raise HTTPException(
                status_code=400,
                detail="Need at least 2 points for upper and lower surfaces"
            )
        if len(request.upper_x) > TRANSIENT_MAX_POINTS or len(request.lower_x) > TRANSIENT_MAX_POINTS:
            raise HTTPException(
                status_code=400,
                detail=f"At most {TRANSIENT_MAX_POINTS} points per surface"
            )

        check_alpha_range(request.alpha_start, request.alpha_end, request.alpha_step, TRANSIENT_MAX_ANGLES)

        # Run analysis directly (no caching)
        analysis_results = analyze_airfoil(
            upper_x_coords=request.upper_x,
            upper_y_coords=request.upper_y,
            lower_x_coords=request.lower_x,
            lower_y_coords=request.lower_y,
            reynolds_number=request.reynolds,
            mach_number=request.mach,
            alpha_range=[request.alpha_start, request.alpha_end, request.alpha_step],
            n_crit=request.n_crit,
            airfoil_name=request.airfoil_name
        )
        
        return analysis_results
        
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(
            status_code=400,
            detail=str(e)
        )
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=f"Error analyzing airfoil: {str(e)}"
        )


@app.post("/api/bezier-fit", response_model=BezierFitResponse)
def bezier_fit(request: BezierFitRequest):
    """
    Fit Bezier curves to airfoil coordinates.
    Returns control points and fitted curve data for upper and lower surfaces.
    """
    try:
        # Validate coordinate arrays
        if len(request.upper_x) != len(request.upper_y):
            raise HTTPException(
                status_code=400,
                detail="Upper X and Y coordinate arrays must have the same length"
            )
        if len(request.lower_x) != len(request.lower_y):
            raise HTTPException(
                status_code=400,
                detail="Lower X and Y coordinate arrays must have the same length"
            )
        if len(request.upper_x) < 2 or len(request.lower_x) < 2:
            raise HTTPException(
                status_code=400,
                detail="Need at least 2 points for upper and lower surfaces"
            )

        # Initialize fitter with requested order
        fitter = BezierFitter(order=request.order)

        # Fit curves to both surfaces
        result = fitter.fit(
            upper_x=request.upper_x,
            upper_y=request.upper_y,
            lower_x=request.lower_x,
            lower_y=request.lower_y
        )

        # Build response
        return BezierFitResponse(
            **{
                key: BezierPoints(x=result[key][:, 0].tolist(), y=result[key][:, 1].tolist())
                for key in ('upper_control_points', 'lower_control_points', 'upper_curve', 'lower_curve')
            },
            order=result['order'],
            upper_max_error_pct=result['upper_max_error_pct'],
            lower_max_error_pct=result['lower_max_error_pct']
        )

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=f"Bezier fitting failed: {str(e)}"
        )


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)

