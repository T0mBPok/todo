import { createApp } from 'vue'
import App from './App.vue'
import { installErrorHandlers } from './shared/errors.js'
import './style.css'
import './impulse.css'
import './design.css'
const app = createApp(App)
installErrorHandlers(app)
app.mount('#app')

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', {updateViaCache:'none'})
      .catch(() => window.dispatchEvent(new Event('impulse:offline-unavailable')))
  })
}
