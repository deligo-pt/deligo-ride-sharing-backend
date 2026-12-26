/** Test runner and waiting helpers. Opens no connection, so any script can use it. */
export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const until = async (
  label: string,
  condition: () => Promise<boolean> | boolean,
  timeoutMs = 30_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await Promise.resolve(condition()).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for: ${label}`);
};

export const runner = () => {
  const failures: string[] = [];
  let passed = 0;
  return {
    section: (title: string): void => {
      process.stdout.write(`\n── ${title}\n`);
    },
    test: async (name: string, body: () => void | Promise<void>): Promise<void> => {
      try {
        await body();
        passed += 1;
        process.stdout.write(`✅ ${name}\n`);
      } catch (err) {
        failures.push(name);
        process.stdout.write(
          `❌ ${name}\n   ${(err as Error).message.split('\n').join('\n   ')}\n`,
        );
      }
    },
    finish: (): number => {
      process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
      for (const name of failures) process.stdout.write(`  ✗ ${name}\n`);
      return failures.length === 0 ? 0 : 1;
    },
  };
};
