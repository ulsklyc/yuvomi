// Without lit-html, a function called render is not lit's.
/** @param {string} value @param {Element} el */
const render = (value, el) => el.append(value);
const el = document.createElement('div');
render('x', el);
el.replaceChildren();
