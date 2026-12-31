// The app's real stylesheet, with motion off so nothing is measured mid-animation.
import './fake-api'
import '@/styles.css'

const still = document.createElement('style')
still.textContent =
	'*, *::before, *::after { animation: none !important; transition: none !important; }'
document.head.appendChild(still)
