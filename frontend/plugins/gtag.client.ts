import VueGtag from 'vue-gtag'

export default defineNuxtPlugin((nuxtApp) => {
  const config = useRuntimeConfig()

  nuxtApp.vueApp.use(VueGtag, {
    // loaded by startAnalytics, after consent where it is needed
    bootstrap: false,
    config: {
      id: config.public.gaId,
    },
  }, nuxtApp.$router)

  if (analyticsAllowed())
    startAnalytics()
})
