// Incremental Server-Sent Events parser for the streaming chat
// endpoint. Pure and unit-testable: feed it text chunks as they
// arrive, it returns complete { event, data } objects and keeps the
// partial tail buffered.
export function createSseParser() {
  let buffer = '';
  return {
    push(chunk) {
      buffer += chunk;
      const events = [];
      let idx;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        let event = 'message';
        const dataLines = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) continue;
        try {
          events.push({ event, data: JSON.parse(dataLines.join('\n')) });
        } catch {
          /* garbled event — skip it, keep the stream alive */
        }
      }
      return events;
    },
  };
}
