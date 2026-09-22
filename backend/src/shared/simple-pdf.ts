const ascii = (value: unknown) => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^\x20-\x7E]/g, '?');

const escapePdf = (value: unknown) => ascii(value)
  .replaceAll('\\', '\\\\')
  .replaceAll('(', '\\(')
  .replaceAll(')', '\\)');

function wrapLine(value: string, length = 88): string[] {
  const words = ascii(value).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) current = word;
    else if (`${current} ${word}`.length <= length) current += ` ${word}`;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function createTextPdf(title: string, sourceLines: string[]): Buffer {
  const lines = [
    title,
    '',
    ...sourceLines.flatMap((line) => wrapLine(line))
  ];
  const chunks: string[][] = [];
  for (let index = 0; index < lines.length; index += 42) {
    chunks.push(lines.slice(index, index + 42));
  }
  if (!chunks.length) chunks.push(['']);

  const fontId = 3 + chunks.length * 2;
  const pageIds = chunks.map((_, index) => 3 + index * 2);
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${chunks.length} >>`
  ];
  chunks.forEach((sourcePageLines, index) => {
    const pageLines = [
      ...sourcePageLines,
      `Pagina ${index + 1} de ${chunks.length}`
    ];
    const pageId = pageIds[index]!;
    const contentId = pageId + 1;
    let y = 790;
    const content = pageLines.map((line, lineIndex) => {
      const size = lineIndex === 0 && index === 0 ? 15 : 9;
      const command = `BT /F1 ${size} Tf 46 ${y} Td (${escapePdf(line)}) Tj ET`;
      y -= lineIndex === 0 && index === 0 ? 24 : 17;
      return command;
    }).join('\n');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content, 'ascii')} >>\nstream\n${content}\nendstream`
    );
  });
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  let output = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(output, 'ascii'));
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(output, 'ascii');
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  output += offsets.slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(output, 'ascii');
}
