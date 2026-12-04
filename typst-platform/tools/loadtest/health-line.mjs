// One line of what the server says of itself: heap MB, resident MB, project documents in memory.
// usage: health-line.mjs <base>
try {
  const h = await (await fetch(`${process.argv[2]}/health`, { signal: AbortSignal.timeout(5000) })).json();
  console.log(Math.round(h.memory.heapUsed / 1048576), Math.round(h.memory.rss / 1048576), h.editor.documentsInMemory);
} catch {
  console.log('? ? ?');
}
