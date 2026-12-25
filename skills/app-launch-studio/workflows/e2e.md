# e2e: film an app with an e2e.com test

A scenario can be an [e2e.com](https://e2e.com) test (`runner: e2e`). The test walks through the
app, films only the part worth showing, names its moments and says where elements are on
screen. The film then uses names (`send`, `row-bruno`) instead of seconds and pixels measured
by hand, and a recapture moves them with the footage.

Use it when the app already has e2e.com tests, or when a film lifts elements off the screen.
For a short scene with typing at a human pace, `runner: scene` is still the simplest.

## Set it up

The demo tests live in a project of their own next to `app.yaml`, so the app's repository is
not touched:

```sh
cp -R assets/e2e <app-root>/.app-launch/e2e      # from the skill's folder
cd <app-root>/.app-launch/e2e && npm install
```

An app that already has an e2e.com project can keep its demo tests there instead (the owner
decides; it changes their repository): copy `assets/e2e/film.ts` in and set `cwd`.

No model, account or paid service is involved: use locators and `expect`, never `agent.*`.
Telemetry is off, and the capture runs its own agent-device process, so it does not disturb
other test runs on the machine.

## Write the demo test

One file, one test, one recording:

```ts
import { test } from '@e2e-dev/mobile';
import { expect } from 'e2e';
import { filming } from '../film.ts';

test('send money', async ({ app, screen }) => {
  const film = filming({ app });
  // Off camera: a known state, sign in, prompts, up to the first screen of the scene.
  await app.clearState();
  // ...
  await film.record(async () => {
    await film.areas({ total: screen.getByTestId('total'), 'row-ana': screen.getByText('Ana') });
    await film.mark('send', () => screen.getByTestId('send').tap());
    await expect(screen.getByText('Sent')).toBeVisible();
    await film.hold(1000); // the viewer reads
  });
});
```

- `film.mark(name, action)` names the moment the screen answers `action`. One name, one use.
- `film.areas({...})` waits until the elements hold still, then remembers where they are. Call it
  on the screen where they rise. An area is the accessibility element: often a whole card, so
  the film takes a part of it (`area.part(..)`).
- `film.hold(ms)` leaves time to read: without it tests run too fast to film.
- Check the end state with `expect` inside the test. A test that fails is not a capture.
- **Start on a still screen.** A carousel, an animation that loops or a countdown differs on every
  take. Get past it off camera, and never race a timer with a tap: let the app act by itself and
  wait for the result.
- Synthetic data only. Everything between `record`'s braces is on camera.

Then in `app.yaml`, and capture as usual (`--repeat` too):

```yaml
- id: send-money
  description: Ana sends money and it arrives.
  benefit: Pay a friend in seconds.
  runner: e2e
  test: tests/send-money.e2e.ts
  # timeoutSeconds: 300 # default; the whole test, off-camera part included
  # cwd: ../tool/e2e    # another e2e.com project; target: ios is the default
```

`demo.ready`, `setup` and `reset` run as for any scenario. The test gets `SIMULATOR_UDID` and
`APP_BUNDLE_ID`. Any file of the e2e project (other tests aside) recaptures when it changes; one
imported from outside it does not, so use `--force`. After the capture, look at `marks.png`.

## In a film

`film.ts new` carries all of it into the take:

```rust
take.play(&[(0.0, "send-1.2"), (3.0, "send")])?;             // moments by name
let row = phone.card(&mut scene, take.area("row-ana")?, 0.02, 0xffffff);
let finger = take.touched(1);                                  // where tap 1 landed
```

## When it fails

- **"is owned by session"**: another agent-device session holds that simulator. Finish it or
  use another simulator; do not close a session you did not open.
- **"made 0 recordings"**: the test has no `film.record`, or `video` is on in `e2e.config.ts`.
- A label is not found: read `.e2e/app-launch/results/*/attempt-1/screen-at-failure.txt`, the
  accessibility tree at that moment. Keyboard keys are pressed (`press('Enter')`), not found by label.

iOS Simulator only, like every capture. Verified with e2e 0.26.1 and @e2e-dev/mobile 0.13.1.
