<script setup lang="ts">
const show = ref(false)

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
    <div v-if="show" role="region" aria-label="Support Airfolio" class="grid">
      <!-- justify-end keeps the bottom edge in view while opening, so the content slides down -->
      <div class="flex flex-col justify-end overflow-hidden">
        <div class="border-b border-yellow-300 bg-yellow-100">
          <div class="page-container flex flex-col items-center justify-center gap-3 py-3 text-center text-sm font-medium text-gray-900 sm:flex-row sm:gap-6">
            <p>Airfolio is free and runs on donations. Help keep the servers running.</p>
            <div class="shrink-0">
              <LandingKofiWidget />
            </div>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
