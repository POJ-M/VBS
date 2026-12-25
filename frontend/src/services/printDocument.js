import DOMPurify from 'dompurify';

// Keep the existing report layout while restricting print windows to static content.
export function writePrintDocument(win, html) {
  if (!win) return;
  const clean = DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: true,
    ALLOWED_TAGS: ['html', 'head', 'body', 'style', 'title', 'div', 'main', 'section',
      'header', 'footer', 'article', 'h1', 'h2', 'h3', 'h4', 'b', 'i', 'p', 'span', 'br',
      'hr', 'label', 'strong', 'small', 'em', 'img', 'table', 'thead', 'tbody', 'tfoot',
      'tr', 'th', 'td', 'colgroup', 'col', 'ul', 'li', 'ol'],
    ALLOWED_ATTR: ['class', 'style', 'id', 'alt', 'src', 'width', 'height', 'rowspan', 'colspan'],
  });
  win.opener = null;
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'">`;
  win.document.write('<!doctype html>' + clean.replace('<head>', '<head>' + policy));
  win.document.close();
}
