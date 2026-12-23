import '@fontsource-variable/outfit'
import './style.css'

import { createApp } from 'vue'
import App from './App.vue'
import { initTelemetry } from './lib/telemetry.js'

initTelemetry()

createApp(App).mount('#app')
