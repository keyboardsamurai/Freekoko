import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

/** Stand-in for a spawned `encode` child. */
export class FakeEncoder extends EventEmitter {
  pid: number | undefined = 4242;
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  signals: string[] = [];

  kill(signal: string): boolean {
    this.signals.push(signal);
    return true;
  }

  manifest(): unknown {
    return JSON.parse(String(this.stdin.read()));
  }

  /** Ends the output, then closes the way a real child does. */
  async exit(code: number | null, signal: string | null = null): Promise<void> {
    const drained = [this.stdout, this.stderr].map(
      (s) => new Promise((resolve) => s.once('end', resolve))
    );
    this.stdout.end();
    this.stderr.end();
    await Promise.all(drained);
    this.emit('close', code, signal);
  }
}
