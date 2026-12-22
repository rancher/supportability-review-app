// Line grep for kubectl_get, run off the page thread so a costly regular
// expression cannot freeze the UI. The caller terminates the worker on timeout.
self.onmessage = (event) => {
  const { text, pattern } = event.data || {};

  try {
    if (typeof text !== 'string' || typeof pattern !== 'string' || !pattern) {
      throw new Error('grep needs a text and a pattern');
    }
    const re = new RegExp(pattern);
    const lines = text.split(/\r?\n/).filter((line) => re.test(line));

    self.postMessage({ lines: lines.join('\n') });
  } catch (err) {
    self.postMessage({ error: err && err.message ? err.message : String(err) });
  }
};
