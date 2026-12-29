<script setup lang="ts">
import { SOLVERS, type Solver } from '~/composables/usePolarSolver'
import { tabButtonClasses } from '~/layers/ui/utils/buttons'

defineProps<{ disabled?: boolean }>()
const solver = defineModel<Solver>({ required: true })
</script>

<template>
  <div class="mb-4 flex items-center justify-between gap-3">
    <span id="polar-solver" class="text-sm font-medium text-gray-700">Solver</span>
    <div class="inline-flex gap-1 rounded-lg bg-gray-100 p-1" role="group" aria-labelledby="polar-solver">
      <button
        v-for="s in SOLVERS"
        :key="s.key"
        type="button"
        :class="tabButtonClasses(solver === s.key)"
        :aria-pressed="solver === s.key"
        :disabled="disabled"
        @click="solver = s.key"
      >
        {{ s.label }}
      </button>
    </div>
  </div>
</template>
