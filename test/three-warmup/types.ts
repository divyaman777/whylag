// Right and wrong uses of the types in types/three-warmup.d.ts. Only checked by the TypeScript compiler, see types.test.mjs.
// Every line after "@ts-expect-error" has to be refused, everything else has to be accepted.

import { nonBlockingLinks, warmUp } from '../../types/three-warmup.js';
import type { WarmUpOptions, WarmUpResult } from '../../types/three-warmup.js';

// The compiler accepts this only if both types are exactly the same. `any` is not the same as anything else.

type Same<A, B> = ( <T>() => T extends A ? 1 : 2 ) extends ( <T>() => T extends B ? 1 : 2 ) ? true : false;
const same = <A, B>( _: Same<A, B> ): void => {};

// What matters here of the types of three.js

declare class Object3D { uuid: string; visible: boolean; parent: Object3D | null; children: Object3D[]; }
declare class Scene extends Object3D { fog: object | null; }
declare class Mesh extends Object3D { geometry: object; }
declare class Renderer { get domElement(): HTMLCanvasElement; getPixelRatio(): number; setPixelRatio( value: number ): void; render( scene: Object3D, camera: object ): void; }
declare class WebGLRenderer extends Renderer { getContext(): WebGLRenderingContext | WebGL2RenderingContext; }
declare class WebGPURenderer extends Renderer { renderAsync( scene: Object3D, camera: object ): Promise<void>; }

declare const renderer: WebGLRenderer, gpuRenderer: WebGPURenderer, scene: Scene, camera: object, car: Mesh;

export async function right(): Promise<void> {

	const frame = () => renderer.render( scene, camera );
	const result = await warmUp( { renderer, scene, frame } );
	same<typeof result.missing, Object3D[]>( true );
	same<typeof result.notDrawn, Object3D[]>( true );
	same<keyof typeof result, 'complete' | 'lost' | 'ms' | 'variants' | 'missing' | 'notDrawn' | 'steps' | 'longestStep' | 'started' | 'nonBlocking'>( true );
	if ( result.complete === false ) console.log( result.ms.toFixed(), result.missing.map( ( object ) => object.uuid ) );

	await warmUp( { renderer: gpuRenderer, scene: [ scene, new Scene() ], extra: [ car, new Object3D() ], frame, onProgress: ( done ) => { console.log( done.toFixed( 2 ) ); }, timeLimit: 20000, slice: 30, inFlight: 4, pixelRatio: 0.1, nonBlocking: false } );
	await warmUp( { renderer, scene, frame, extra: undefined, onProgress: undefined, timeLimit: undefined } ); // the same as leaving them out

	const options: WarmUpOptions<Object3D> = { renderer, scene, frame }, later: Promise<WarmUpResult<Object3D>> = warmUp( options );
	same<Awaited<typeof later>, WarmUpResult<Object3D>>( true );

	// three.js without types, for example from a script tag

	const untyped: any = null;
	await warmUp( { renderer: untyped, scene: untyped, frame } );

	const possible: boolean = nonBlockingLinks( renderer.getContext() );
	nonBlockingLinks( renderer.getContext(), 50 );
	console.log( possible );

}

export async function wrong(): Promise<void> {

	// @ts-expect-error - the frame function is needed
	await warmUp( { renderer, scene } );
	// @ts-expect-error - there is no such option
	await warmUp( { renderer, scene, frame() {}, timelimit: 20000 } );
	// @ts-expect-error - the scene is no renderer
	await warmUp( { renderer: scene, scene, frame() {} } );
	// @ts-expect-error - the camera is no scene
	await warmUp( { renderer, scene: camera, frame() {} } );
	// @ts-expect-error - a list is needed
	await warmUp( { renderer, scene, frame() {}, extra: car } );
	// @ts-expect-error - renderAsync() draws after it has returned
	await warmUp( { renderer: gpuRenderer, scene, frame: () => gpuRenderer.renderAsync( scene, camera ) } );
	// @ts-expect-error - an async function may draw after it has returned
	await warmUp( { renderer, scene, frame: async () => { renderer.render( scene, camera ); } } );
	// @ts-expect-error - a context is needed, not the renderer
	nonBlockingLinks( renderer );

}
