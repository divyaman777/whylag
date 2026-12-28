// Every use in this file is right, so it must compile without an error. It is only checked, never run.
import { diagnose, paceFrames, showPanel } from 'whylag';
import type { Cause, CauseShare, DiagnoseOptions, Frame, Gap, GpuTest, Pacing, Panel, PanelOptions, Report, Scope, Second } from 'whylag';
import type {} from 'whylag/console';

// The compiler accepts this only if both types are exactly the same. `any` is not the same as anything else.

type Same<A, B> = ( <T>() => T extends A ? 1 : 2 ) extends ( <T>() => T extends B ? 1 : 2 ) ? true : false;
const same = <A, B>( _: Same<A, B> ): void => {};

// diagnose()

const options: DiagnoseOptions = { slow: 35, low: 25 };
const scope: Scope = diagnose();
diagnose( {} );
diagnose( options );
diagnose( { slow: undefined } ); // the same as leaving it out

const report: Report = scope.report();
scope.report( 20 );
scope.report( Infinity );
same<ReturnType<Scope[ 'text' ]>, string>( true );
scope.text( 20 ).split( '\n' );
same<ReturnType<Scope[ 'reset' ]>, void>( true );
same<ReturnType<Scope[ 'stop' ]>, void>( true );

// The functions do not need `this`.

const { text, stop } = scope;
text();
stop();

// The report

same<Report[ 'main' ], Cause | null>( true );
same<Report[ 'causes' ], CauseShare[]>( true );
same<Report[ 'otherCauses' ], CauseShare[]>( true );
same<Report[ 'drawnOutside' ], number>( true );
same<Report[ 'slow' ], number>( true );
same<Report[ 'clockMs' ], number | null>( true );
same<Report[ 'objects' ], number>( true );
same<Report[ 'gpuLagMs' ], number | null>( true );
same<Report[ 'gpuFps' ], number | null>( true );
same<Report[ 'gpuTest' ], GpuTest | null>( true );
same<Report[ 'error' ], string | null>( true );
same<Report[ 'timeline' ], Second[]>( true );
same<Second[ 'canvas' ], Report[ 'canvas' ]>( true );
same<Report[ 'missing' ], { why: Gap; seconds: number }[]>( true );

for ( const { second, frames, longestFrameMs, recordedMs } of report.timeline ) console.log( second + frames + longestFrameMs + recordedMs );
if ( report.slowest !== null ) console.log( report.slowest.from + report.slowest.to + report.slowest.fps );

if ( report.canvas !== null ) {

	const [ width, height ] = report.canvas;
	const pixels: number = width * height;
	console.log( pixels );

}

const largest = ( report.steady ? report.otherCauses : report.causes )[ 0 ];

if ( largest !== undefined ) {

	console.log( `${ Math.round( 100 * largest.share ) }% ${ largest.what }. ${ largest.hint || largest.fix }` );
	for ( const [ name, ms ] of Object.entries( largest.calls ) ) console.log( `${ name }: ${ ms.toFixed( 1 ) } ms` );
	if ( largest.next !== null ) console.log( `Then ${ largest.next.cause }, ${ largest.next.frameMs.toFixed( 1 ) } ms per frame` );

}

// All causes are known, so this list is complete. A new cause makes this an error until it is added here too.

const advice: Record<Cause, string> = { shader: '', building: '', pipeline: '', read: '', upload: '', script: '', gpu: '', idle: '', outside: '' };
if ( report.main !== null ) console.log( advice[ report.main ] );

// frames()

const frames: Frame[] = scope.frames();
scope.frames( 20 );
const gpuTime: number = frames.reduce( ( sum, frame ) => sum + frame.parts.gpu, 0 );
const longest = frames.reduce<Frame | null>( ( a, b ) => a === null || b.ms > a.ms ? b : a, null );
if ( longest !== null ) console.log( gpuTime, longest.start, longest.drawCalls, longest.vertices, longest.uploadedBytes, longest.shadersBuilt );
same<Frame[ 'gpuLagMs' ], number | null>( true );
same<Frame[ 'objects' ], number>( true );

// testGpu()

const checkGpu = async (): Promise<void> => {

	const test: GpuTest = await scope.testGpu();
	await scope.testGpu( { rounds: 1 } );
	await scope.testGpu( { seconds: 1, rounds: 3 } );
	await scope.testGpu( { wait: 20, onWait: ( isWaiting ) => console.log( isWaiting ? 'waiting' : 'testing' ) } );
	same<GpuTest[ 'main' ], 'effects' | 'pixels' | 'geometry' | 'commands' | 'compositing' | 'other' | 'geometry or commands' | null>( true );
	same<GpuTest[ 'shares' ], { effects: number | null; pixels: number; geometry: number | null; commands: number | null; compositing: number | null; other: number | null }>( true );
	same<GpuTest[ 'withoutEffectsMs' ], number | null>( true );
	same<GpuTest[ 'withoutDrawsMs' ], number | null>( true );
	same<GpuTest[ 'withoutPictureMs' ], number | null>( true );
	same<GpuTest[ 'unclear' ], boolean>( true );
	same<GpuTest[ 'faster' ], boolean>( true );
	same<GpuTest[ 'measured' ], Record<string, unknown>>( true );
	console.log( test.shares.pixels * test.frameMs, test.withoutPixelsMs, test.oneTriangleMs, test.text );
	if ( test.shares.geometry !== null ) console.log( `${ Math.round( 100 * test.shares.geometry ) }% shorter without the geometry` );

};
void checkGpu();

// showPanel() and paceFrames()

const panelOptions: PanelOptions = { seconds: 10, slow: 35, low: 25 };
const panel: Panel = showPanel();
showPanel( panelOptions );
panel.scope.reset();
panel.close();

const pacing: Pacing = paceFrames();
paceFrames( { maxFrames: 1 } );
same<Pacing[ 'skipped' ], number>( true );
pacing.stop();

// The version for the browser console is a plain script that uses global names.

globalThis.whylagOptions = { panel: false, slow: 35 };
globalThis.whylagOptions = { seconds: 10 };
globalThis.whylagOptions = undefined;
same<typeof whylag.scope, Scope>( true );
whylag.diagnose().report();
whylag.showPanel().close();
whylag.paceFrames().stop();
whylag.close?.();
