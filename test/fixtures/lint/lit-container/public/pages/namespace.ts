// A container of render() reached through a namespace import.
import * as lit from 'lit-html';

const box = document.createElement('div');
lit.render(lit.html`<p></p>`, box);
box.replaceChildren(); // container-7
