/* Lemma entry point. */

import { startApp } from './app.js';

startApp(document.getElementById('app')).catch((error) => {
  console.error(error);
  const root = document.getElementById('app');
  root.textContent = `Lemma could not start: ${error.message}`;
  root.classList.add('app-failed');
});
