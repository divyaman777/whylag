// Every line after "@ts-expect-error" is wrong and has to be refused. If the types let one through, the compiler says so.
import { diagnose, paceFrames, showPanel } from 'whylag';
import type { Report } from 'whylag';
import type {} from 'whylag/console';

const scope = diagnose(), report = scope.report(), frame = scope.frames()[ 0 ]!, cause = report.causes[ 0 ]!;

// @ts-expect-error - there is no such option
diagnose( { slwo: 50 } );
// @ts-expect-error - a number is needed
diagnose( { slow: '50' } );
// @ts-expect-error - options are an object
diagnose( 50 );
// @ts-expect-error - a number is needed
scope.report( '20' );
// @ts-expect-error - options are an object
scope.testGpu( 2 );
// @ts-expect-error - there is no such option
scope.testGpu( { round: 2 } );
// @ts-expect-error - a number of seconds is needed
scope.testGpu( { wait: true } );
// @ts-expect-error - testGpu() has to be awaited
console.log( scope.testGpu().main );
// @ts-expect-error - null if the test cannot tell geometry and draw calls apart
scope.testGpu().then( ( test ) => test.shares.commands.toFixed( 1 ) );
// @ts-expect-error - there is no such function
scope.start();

// @ts-expect-error - there is no such field
console.log( report.framesPerSecond );
// @ts-expect-error - there is no such cause
if ( report.main === 'cpu' ) console.log( report );
// @ts-expect-error - null if the game ran well
report.main.toUpperCase();
// @ts-expect-error - null if nothing was drawn
console.log( report.canvas[ 0 ] );
// @ts-expect-error - a picture has two sizes
console.log( report.canvas?.[ 2 ] );
// @ts-expect-error - null if the speed hardly changed
console.log( report.slowest.from );
// @ts-expect-error - null if nothing was drawn in this second
console.log( report.timeline[ 0 ]!.canvas[ 0 ] );
// @ts-expect-error - there is no such reason
console.log( report.missing.some( ( x ) => x.why === 'asleep' ) );
// @ts-expect-error - null if the browser cannot tell
report.gpuLagMs.toFixed();
// @ts-expect-error - null if the browser cannot tell
report.gpuFps.toFixed();
// @ts-expect-error - null as long as testGpu() has not run
console.log( report.gpuTest.main );
// @ts-expect-error - what is in `measured` can change, so nothing may depend on it
console.log( report.gpuTest!.measured.frameMs.toFixed() );
// @ts-expect-error - most fields are missing
const empty: Report = { main: null };
console.log( empty );

// @ts-expect-error - a function that did not run has no time
cause.calls.readPixels.toFixed();
// @ts-expect-error - only the cause `gpu` has it, and not always
console.log( cause.next.frameMs );
// @ts-expect-error - there is no such cause
console.log( frame.parts.cpu );
// @ts-expect-error - it is called ms
console.log( frame.dt );

// @ts-expect-error - there is no such option
showPanel( { second: 20 } );
// @ts-expect-error - only the console version has this option
showPanel( { panel: false } );
// @ts-expect-error - the recorder is in panel.scope
showPanel().report();
// @ts-expect-error - a number is needed
paceFrames( { maxFrames: '2' } );
// @ts-expect-error - only the library counts
paceFrames().skipped = 0;

// @ts-expect-error - has to be true or false
globalThis.whylagOptions = { panel: 'no' };
// @ts-expect-error - without a panel there is nothing to close
whylag.close();

// @ts-expect-error - there is no default export
import nothing from 'whylag';
// @ts-expect-error - the files inside the package are not public
import * as inside from 'whylag/src/diagnose.js';
console.log( nothing, inside );
