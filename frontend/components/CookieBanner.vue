<script setup lang="ts">
const { showBanner, accept, reject } = useCookieConsent()
</script>

<template>
  <div
    v-if="showBanner"
    role="region"
    aria-label="Cookie consent"
    class="fixed inset-x-0 bottom-0 z-50 border-t border-gray-200 bg-white"
  >
    <div class="page-container flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
      <p class="text-sm text-gray-700">
        We use analytics cookies to understand how Airfolio is used.
        <NuxtLink to="/about/privacypolicy" class="font-medium text-primary-600 underline hover:text-primary-700">Privacy policy</NuxtLink>
      </p>
      <div class="flex gap-2">
        <VButton type="button" color="light" size="sm" class="flex-1 sm:w-24 sm:flex-none" @click="reject">
          Reject
        </VButton>
        <VButton type="button" color="primary" size="sm" class="flex-1 sm:w-24 sm:flex-none" @click="accept">
          Accept
        </VButton>
      </div>
    </div>
  </div>
</template>
