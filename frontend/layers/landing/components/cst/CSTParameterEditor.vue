<script setup lang="ts">
import type { CSTParameters } from '~/composables/useCSTParameters'
import type { Database } from '~/types/database.types'
import SparAirfoilSelector from '~/layers/landing/components/spar/SparAirfoilSelector.vue'

type Airfoil = Database['public']['Tables']['airfoils']['Row']

interface Props {
  parameters: CSTParameters
  /** Off while the parent refits the weights itself on a count change */
  refitOnOrderChange?: boolean
  /** The parent places CSTParameterCard itself and sends its update-order to changeOrder */
  hideParameters?: boolean
}

interface Emits {
  (e: 'update:parameters', params: CSTParameters): void
  (e: 'update-order', order: number): void
}

const props = withDefaults(defineProps<Props>(), { refitOnOrderChange: true })
const emit = defineEmits<Emits>()

const { fetchAirfoilGeometry } = useAirfoils()
const { fitCSTToGeometry } = useCSTParameters()

// Airfoil fit state
const selectedAirfoil = ref<Airfoil | null>(null)
const isFitting = ref(false)

const handleFitToAirfoil = async (weights = props.parameters.order + 1) => {
  if (!selectedAirfoil.value) return

  isFitting.value = true
  try {
    // Weights are fitted (and shown) in the standard CST frame: true LE at the origin, unit chord along x
    emit('update:parameters', fitCSTToGeometry(await fetchAirfoilGeometry(selectedAirfoil.value.id), weights))
  } catch (err) {
    console.error('Error fitting CST parameters:', err)
  } finally {
    isFitting.value = false
  }
}

// The refit needs the airfoil picked here, so a count change always comes through the editor
function changeOrder(order: number) {
  // Read before the emit: the value from before this count change
  const refit = props.refitOnOrderChange && selectedAirfoil.value
  emit('update-order', order)
  // Re-fit instead of keeping the parent's default weights; the fit awaits a fetch, so it lands after that reset
  if (refit)
    handleFitToAirfoil(order + 1)
}
defineExpose({ changeOrder })
</script>

<template>
  <div class="space-y-6">
    <!-- Fit to Airfoil -->
    <VPanel title="Fit to airfoil" description="Fit the weights to an existing airfoil from the catalog.">
      <div class="flex items-center gap-2">
        <SparAirfoilSelector
          v-model="selectedAirfoil"
          class="min-w-0 flex-1"
          input-id="cst-fit-search"
          label="Airfoil to fit"
          hide-label
          :show-selection-summary="false"
        />
        <VButton
          type="button"
          color="light"
          :disabled="!selectedAirfoil || isFitting"
          @click="handleFitToAirfoil()"
        >
          <Icon :name="isFitting ? 'heroicons:arrow-path' : 'heroicons:sparkles'"  class="h-4 w-4" :class="{ 'animate-spin': isFitting }" aria-hidden="true" />
          <span class="whitespace-nowrap">{{ isFitting ? 'Fitting...' : 'Fit' }}</span>
        </VButton>
      </div>
    </VPanel>

    <slot />

    <CSTParameterCard
      v-if="!hideParameters"
      :parameters="parameters"
      @update:parameters="emit('update:parameters', $event)"
      @update-order="changeOrder"
    />
  </div>
</template>
