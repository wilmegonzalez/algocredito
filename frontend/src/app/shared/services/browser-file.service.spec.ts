import { BrowserFileService } from './browser-file.service';

describe('BrowserFileService', () => {
  let service: BrowserFileService;
  let createObjectUrl: jasmine.Spy<typeof URL.createObjectURL>;
  let revokeObjectUrl: jasmine.Spy<typeof URL.revokeObjectURL>;

  beforeEach(() => {
    jasmine.clock().install();
    service = new BrowserFileService();
    createObjectUrl = spyOn(URL, 'createObjectURL')
      .and.returnValue('blob:algocredito-test');
    revokeObjectUrl = spyOn(URL, 'revokeObjectURL');
  });

  afterEach(() => {
    jasmine.clock().uninstall();
  });

  it('abre el Blob en una pestaña aislada y revoca la URL después de un minuto', () => {
    const blob = new Blob(['pdf'], { type: 'application/pdf' });
    const open = spyOn(window, 'open').and.returnValue(null);

    service.open(blob);

    expect(createObjectUrl).toHaveBeenCalledOnceWith(blob);
    expect(open).toHaveBeenCalledOnceWith(
      'blob:algocredito-test',
      '_blank',
      'noopener,noreferrer'
    );
    expect(revokeObjectUrl).not.toHaveBeenCalled();

    jasmine.clock().tick(59_999);
    expect(revokeObjectUrl).not.toHaveBeenCalled();
    jasmine.clock().tick(1);
    expect(revokeObjectUrl)
      .toHaveBeenCalledOnceWith('blob:algocredito-test');
  });

  it('descarga con el nombre recibido y revoca la URL inmediatamente', () => {
    const blob = new Blob(['csv'], { type: 'text/csv;charset=utf-8' });
    const anchor = window.document.createElement('a');
    const click = spyOn(anchor, 'click');
    const createElement = spyOn(window.document, 'createElement')
      .and.returnValue(anchor);

    service.download(blob, 'algocredito-pagos-2026-08-01.csv');

    expect(createObjectUrl).toHaveBeenCalledOnceWith(blob);
    expect(createElement).toHaveBeenCalledOnceWith('a');
    expect(anchor.href).toBe('blob:algocredito-test');
    expect(anchor.download).toBe('algocredito-pagos-2026-08-01.csv');
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrl)
      .toHaveBeenCalledOnceWith('blob:algocredito-test');
  });

  it('imprime en un iframe oculto y lo limpia un minuto después de cargar', () => {
    const blob = new Blob(['pdf'], { type: 'application/pdf' });
    const focus = jasmine.createSpy('focus');
    const print = jasmine.createSpy('print');
    const remove = jasmine.createSpy('remove');
    const frame = {
      style: {},
      src: '',
      onload: null,
      contentWindow: { focus, print },
      remove
    } as unknown as HTMLIFrameElement;
    const createElement = spyOn(window.document, 'createElement')
      .and.returnValue(frame);
    const appendChild = spyOn(window.document.body, 'appendChild')
      .and.returnValue(frame);

    service.print(blob);

    expect(createObjectUrl).toHaveBeenCalledOnceWith(blob);
    expect(createElement).toHaveBeenCalledOnceWith('iframe');
    expect(frame.style.position).toBe('fixed');
    expect(frame.style.width).toBe('1px');
    expect(frame.style.height).toBe('1px');
    expect(frame.style.opacity).toBe('0');
    expect(frame.src).toBe('blob:algocredito-test');
    expect(appendChild).toHaveBeenCalledOnceWith(frame);
    expect(frame.onload).not.toBeNull();

    frame.onload?.call(frame, new Event('load'));

    expect(focus).toHaveBeenCalledTimes(1);
    expect(print).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    expect(revokeObjectUrl).not.toHaveBeenCalled();

    jasmine.clock().tick(60_000);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrl)
      .toHaveBeenCalledOnceWith('blob:algocredito-test');
  });
});
