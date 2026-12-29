// Computes flow fields off the main thread, one per message.
import type { MfoilFlow } from './index.ts'
import { type FlowGrid, flowField } from './flowField.ts'

onmessage = ({ data }: MessageEvent<{ flow: MfoilFlow; grid: FlowGrid }>) => postMessage(flowField(data.flow, data.grid))
