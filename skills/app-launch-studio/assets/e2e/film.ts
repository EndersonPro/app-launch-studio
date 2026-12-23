/**
 * What a demo test says to the film, on top of e2e's own fixtures. Everything goes into the
 * run's report as named steps, where capture.ts reads it:
 *
 *   const film = filming({ app });
 *   // ... off camera: sign in, open the screen the scene starts on
 *   await film.record(async () => {
 *     await film.areas({ total: screen.getByTestId('total') });   // where it is on screen
 *     await film.mark('send', () => screen.getByTestId('send').tap());
 *     await expect(screen.getByText('Sent')).toBeVisible();
 *     await film.hold(800);                                     // for the viewer to read
 *   });
 */
import { test } from 'e2e';
import type { TestFixtures } from 'e2e';

type App = TestFixtures['app'];
type Locator = ReturnType<TestFixtures['screen']['getByText']>;

/** Marks and areas are named like marks in app.yaml: lowercase words joined by hyphens. */
const NAME = /^[a-z][a-z0-9]*(-[a-z][a-z0-9]*)*$/;

export function filming({ app }: { app: App }) {
  const named = (name: string) => {
    if (!NAME.test(name)) throw new Error(`"${name}" is not a name: use lowercase words joined by hyphens`);
    return name;
  };
  const hold = (ms: number) => test.step(`film hold ${ms}`, () => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  return {
    /** Records the screen while `scene` runs. One recording per test. */
    async record(scene: () => Promise<void>): Promise<void> {
      await app.startRecording({ name: 'film' });
      await hold(1000);
      await scene();
      await hold(1000);
      await app.stopRecording();
    },
    /** Names the moment of what `action` does first: `send`, then `send+0.4` in the film. */
    mark<T>(name: string, action: () => Promise<T>): Promise<T> {
      return test.step(`film mark ${named(name)}`, action);
    },
    /**
     * Remembers where elements are on screen now, to lift them off the glass later. It waits for
     * them to stop moving first: a box read while a screen slides in is wrong.
     */
    async areas(elements: Record<string, Locator>): Promise<void> {
      const read = async () => {
        const boxes: Record<string, string> = {};
        for (const [name, element] of Object.entries(elements)) {
          const box = await element.boundingBox();
          if (!box) throw new Error(`area "${name}": the element is not on screen`);
          boxes[named(name)] = [box.x, box.y, box.width, box.height].map((n) => Math.round(n * 100) / 100).join(' ');
        }
        return boxes;
      };
      const deadline = Date.now() + 5_000;
      let boxes = await read();
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 120));
        const again = await read();
        if (JSON.stringify(again) === JSON.stringify(boxes)) break;
        if (Date.now() > deadline) throw new Error(`these elements never hold still: ${Object.keys(elements).join(', ')}`);
        boxes = again;
      }
      for (const [name, box] of Object.entries(boxes)) await test.step(`film area ${name} ${box}`, async () => {});
    },
    /** Holds still for the viewer to read. */
    hold,
  };
}
