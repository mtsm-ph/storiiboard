// A confirm for what can't be undone asks in a window of the app's own (polish B), in the desktop app and the browser
// build alike, so the end-to-end tests answer the same window people see.
export { confirmForGood } from './ask';

// One way of writing a size everywhere (D.7 review, L3): attachment.ts's, with its GB form and "0 KB" for nothing.
export { sizeLabel } from '../core/model/attachment';
