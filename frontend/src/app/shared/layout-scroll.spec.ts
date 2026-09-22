/**
 * Contrato de desplazamiento del armazón.
 *
 * Estas pruebas miden el reparto real en el navegador, no leen el CSS. Nacieron
 * de un fallo en producción: siete formularios modales quedaron sin región
 * desplazable y, como el modal recorta por diseño, sus últimos campos y sus
 * botones eran inalcanzables en cualquier pantalla baja. No se veía al escribir
 * la plantilla, solo al usarla.
 *
 * El caso que se prueba es el de un formulario al que se le olvidó `panel-body`,
 * porque olvidarla es justo lo que pasó.
 */
describe('contrato de desplazamiento del armazón', () => {
  let host: HTMLElement;

  function montar(html: string): HTMLElement {
    host = document.createElement('div');
    host.innerHTML = html;
    document.body.appendChild(host);
    return host;
  }

  afterEach(() => host?.remove());

  function modalDeFormulario(envuelto: boolean, campos: number): string {
    const etiquetas = Array.from(
      { length: campos },
      (_, i) => `<label>Campo ${i}<input></label>`
    ).join('');
    const rejilla = `<div class="form-grid">${etiquetas}</div>`;
    return `
      <div class="modal-backdrop form-modal">
        <section class="modal">
          <div class="modal-header"><h2>Título</h2></div>
          ${envuelto ? `<form>${rejilla}</form>` : rejilla}
          <div class="modal-actions"><button class="button primary">Guardar</button></div>
        </section>
      </div>`;
  }

  for (const envuelto of [false, true]) {
    const donde = envuelto ? 'dentro de un form' : 'como hijo directo';
    it(`la rejilla ${donde} se desplaza aunque no lleve panel-body`, () => {
      const raiz = montar(modalDeFormulario(envuelto, 40));
      const rejilla = raiz.querySelector('.form-grid') as HTMLElement;

      expect(getComputedStyle(rejilla).overflowY).toBe('auto');
      expect(rejilla.scrollHeight).toBeGreaterThan(rejilla.clientHeight);
    });

    it(`ningún campo del modal ${donde} queda recortado`, () => {
      const raiz = montar(modalDeFormulario(envuelto, 40));
      const modal = raiz.querySelector('.modal') as HTMLElement;
      const rejilla = raiz.querySelector('.form-grid') as HTMLElement;

      // Esta es la medida que delata el fallo. Sin región desplazable la
      // rejilla se dibuja a su altura natural —cinco veces la del modal— y
      // el `overflow: hidden` del modal recorta el resto sin dejar rastro:
      // no hay barra, no hay aviso, los campos de abajo no existen para quien
      // usa la pantalla. Acotada al modal, todo se alcanza desplazando.
      expect(rejilla.getBoundingClientRect().height)
        .toBeLessThanOrEqual(Math.ceil(modal.getBoundingClientRect().height));
    });
  }

  it('una rejilla anidada no crea su propia barra de desplazamiento', () => {
    const raiz = montar(`
      <div class="modal-backdrop form-modal">
        <section class="modal">
          <div class="modal-header"><h2>Título</h2></div>
          <div class="form-grid">
            <section><div class="form-grid"><label>Anidado<input></label></div></section>
          </div>
          <div class="modal-actions"></div>
        </section>
      </div>`);
    const rejillas = raiz.querySelectorAll('.form-grid');

    expect(rejillas.length).toBe(2);
    expect(getComputedStyle(rejillas[1] as HTMLElement).overflowY).not.toBe('auto');
  });

  it('una tabla ancha se alcanza desplazando su contenedor', () => {
    const raiz = montar(`
      <div style="width: 320px">
        <div class="table-wrap">
          <table class="data-table"><tbody><tr><td>x</td></tr></tbody></table>
        </div>
      </div>`);
    const envoltura = raiz.querySelector('.table-wrap') as HTMLElement;

    expect(getComputedStyle(envoltura).overflowX).toBe('auto');
    expect(envoltura.scrollWidth).toBeGreaterThan(envoltura.clientWidth);
  });
});
