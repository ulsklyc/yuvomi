// Without lit-html, a function called render is not lit's.
const render = (value, el) => el.append(value);
const el = document.createElement('div');
render('x', el);
el.replaceChildren();
