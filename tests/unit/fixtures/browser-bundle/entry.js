import { greeting } from './part.js';
document.title = greeting;
if (import.meta.hot) import.meta.hot.accept();
