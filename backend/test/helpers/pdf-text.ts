const winAnsiDecoder = new TextDecoder('windows-1252');

/**
 * Extrae cadenas de texto mostradas por operadores PDF `Tj` y las decodifica
 * según WinAnsiEncoding. No consulta offsets, números de objeto ni la forma
 * concreta de los streams que contienen el contenido.
 */
export function extractPdfText(pdf: Buffer): string {
  const source = pdf.toString('latin1');
  const output: string[] = [];

  for (let index = 0; index < source.length; index += 1) {
    if (source[index] !== '(') continue;

    const bytes: number[] = [];
    let depth = 1;
    let cursor = index + 1;
    let closedAt = -1;

    while (cursor < source.length && depth > 0) {
      const byte = source.charCodeAt(cursor);
      if (byte === 0x5c) {
        cursor += 1;
        if (cursor >= source.length) break;
        const escaped = source.charCodeAt(cursor);

        if (escaped >= 0x30 && escaped <= 0x37) {
          let octal = String.fromCharCode(escaped);
          for (let count = 1; count < 3; count += 1) {
            const next = source.charCodeAt(cursor + 1);
            if (next < 0x30 || next > 0x37) break;
            cursor += 1;
            octal += String.fromCharCode(next);
          }
          bytes.push(parseInt(octal, 8));
        } else if (escaped === 0x6e) bytes.push(0x0a);
        else if (escaped === 0x72) bytes.push(0x0d);
        else if (escaped === 0x74) bytes.push(0x09);
        else if (escaped === 0x62) bytes.push(0x08);
        else if (escaped === 0x66) bytes.push(0x0c);
        else if (escaped === 0x0a) { /* escaped line continuation */ }
        else if (escaped === 0x0d) {
          if (source.charCodeAt(cursor + 1) === 0x0a) cursor += 1;
        } else bytes.push(escaped);
      } else if (byte === 0x28) {
        depth += 1;
        bytes.push(byte);
      } else if (byte === 0x29) {
        depth -= 1;
        if (depth > 0) bytes.push(byte);
        else closedAt = cursor;
      } else {
        bytes.push(byte);
      }
      cursor += 1;
    }

    if (closedAt < 0) continue;
    const afterString = source.slice(closedAt + 1).match(/^\s*Tj\b/);
    if (!afterString) continue;

    output.push(winAnsiDecoder.decode(Uint8Array.from(bytes)));
    index = closedAt;
  }

  return output.join('\n');
}
