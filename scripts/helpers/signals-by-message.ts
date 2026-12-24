// Windows ends a child at once instead of delivering SIGTERM, so a test sends the name of the signal
// as a message and the process receives it as if the operating system had sent it.
process.on('message', (signal) => {
  process.emit(signal as 'SIGTERM');
});
