const STORAGE_KEY = 'cookie-consent'
type Choice = 'accepted' | 'rejected'

let started = false

// localStorage can throw in private mode; treat that as no choice
function readChoice() {
  try {
    return localStorage.getItem(STORAGE_KEY)
  }
  catch {
    return null
  }
}

function saveChoice(choice: Choice) {
  try {
    localStorage.setItem(STORAGE_KEY, choice)
  }
  catch {
    // not saved, so the banner asks again on the next visit
  }
}

function needsConsent() {
  return isEuTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone)
}

/** Client only. */
export function analyticsAllowed() {
  return !needsConsent() || readChoice() === 'accepted'
}

/** Loads Google Analytics and Microsoft Clarity once. Client only. */
export async function startAnalytics() {
  if (started)
    return
  started = true

  // Microsoft Clarity (heat maps and session recordings); skipped in dev so local sessions are not recorded
  if (!import.meta.dev) {
    const w = window as any
    w.clarity = w.clarity || ((...args: unknown[]) => {
      (w.clarity.q = w.clarity.q || []).push(args)
    })
    const script = document.createElement('script')
    script.async = true
    script.src = 'https://www.clarity.ms/tag/100gqfz7ykv'
    document.head.appendChild(script)
  }

  // imported here because the package's CommonJS entry fails to load in Node during pre-rendering
  const { bootstrap } = await import('vue-gtag')
  await bootstrap()
}

export function useCookieConsent() {
  // false in the pre-rendered HTML; set after mount to avoid a hydration mismatch
  const showBanner = useState<boolean>('cookie_banner', () => false)
  onMounted(() => {
    const choice = readChoice()
    showBanner.value = needsConsent() && choice !== 'accepted' && choice !== 'rejected'
  })

  function accept() {
    saveChoice('accepted')
    showBanner.value = false
    startAnalytics()
  }

  function reject() {
    saveChoice('rejected')
    showBanner.value = false
  }

  return { showBanner, accept, reject }
}
