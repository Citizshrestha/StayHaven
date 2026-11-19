// Plain text of the FAQ / legal page format (**bold**, "- " bullets), for
// search and for search-engine structured data.
export const toPlainText = (text = '') =>
  String(text).replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/^\s*[-•]\s+/gm, '• ').replace(/\n{2,}/g, '\n').trim();
