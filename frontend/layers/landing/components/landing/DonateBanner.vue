<script setup lang="ts">
const show = ref(false)
// shortcut: dismissal lasts until the page is reloaded, store it if it should last longer
const dismissed = useState('donateBannerDismissed', () => false)

// The page is pre-rendered, so the date has to be checked in the visitor's browser
onMounted(() => {
  show.value = isDonateSeason(new Date())
})
</script>

<template>
  <Transition
    enter-active-class="transition-[grid-template-rows] duration-700 ease-out motion-reduce:transition-none"
    enter-from-class="grid-rows-[0fr]"
    enter-to-class="grid-rows-[1fr]"
  >
    <div v-if="show && !dismissed" role="region" aria-label="Support Airfolio" class="grid">
      <!-- justify-end keeps the bottom edge in view while opening, so the content slides down -->
      <div class="flex flex-col justify-end overflow-hidden">
        <div class="relative border-b border-yellow-300 bg-yellow-100">
          <div class="page-container flex flex-col items-center justify-center gap-3 px-10 py-3 text-center text-sm font-medium text-gray-900 sm:flex-row sm:gap-6">
            <p>Airfolio is free and runs on donations. Help keep the servers running.</p>
            <div class="shrink-0">
              <LandingKofiWidget />
            </div>
          </div>
          <button
            type="button"
            class="absolute right-2 top-2 rounded p-1 text-gray-600 hover:text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 sm:top-1/2 sm:-translate-y-1/2"
            aria-label="Dismiss donation banner"
            @click="dismissed = true"
          >
            <Icon name="heroicons:x-mark-20-solid" class="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>
