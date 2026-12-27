// Types for stutterscope/three-warmup. Written by hand, because the code itself is plain JavaScript (in ../src).
//
// @types/three is not needed: the few things that matter are described here, so this fits every version of three.js. If you do have it, the
// lists of objects in the result get its type `Object3D`.

/** A `WebGLRenderer` or a `WebGPURenderer` of three.js. */
export interface ThreeRenderer {
	readonly domElement: HTMLCanvasElement | OffscreenCanvas;
	getPixelRatio(): number;
	setPixelRatio( value: number ): void;
}

/** A `Scene` of three.js. `T` is the type of the objects in it. */
export interface ThreeScene<T> {
	children: T[];
	visible: boolean;
}

export interface WarmUpOptions<T> {
	renderer: ThreeRenderer;
	/** The scene, or a list of all scenes that `frame` draws. */
	scene: ThreeScene<T> | readonly ThreeScene<T>[];
	/**
	 * Draws one frame exactly the way the game does, with all passes, and does nothing else: it is called many times. It has to draw before
	 * it returns, so use `render()` in it and not `renderAsync()`.
	 */
	frame: () => void | undefined;
	/** Objects that will be added to the (first) scene later. Lights in them are left out. */
	extra?: readonly T[] | undefined;
	/** Called after every step. `done` goes from 0 to 1. */
	onProgress?: ( ( done: number ) => void ) | undefined;
	/** The helper stops after this many milliseconds and tells what is missing. Time in which the page is hidden does not count. Default: 40000 */
	timeLimit?: number | undefined;
	/** How many milliseconds the page should need for one step. The browser needs time for the shaders as well, so the picture can stand still for longer. Default: 50 */
	slice?: number | undefined;
	/** When so many shaders are being built, the next ones have to wait. Default: 8 */
	inFlight?: number | undefined;
	/** The pixel ratio is multiplied by this meanwhile, so that the GPU has little to draw. Default: 0.05 */
	pixelRatio?: number | undefined;
	/** `false`: every shader blocks the page while it is built, as three.js does by itself. Default: true */
	nonBlocking?: boolean | undefined;
}

export interface WarmUpResult<T> {
	/**
	 * `true`: nothing is left to build for these objects, wherever they appear in play. If the game changes its lights, fog or effects later,
	 * three.js needs other shaders: call `warmUp()` again then.
	 */
	complete: boolean;
	/** `true`: the browser took the graphics device away meanwhile. Call `warmUp()` again when it is back. */
	lost: boolean;
	/** How long it took, in milliseconds. */
	ms: number;
	/** How many different kinds of objects were found: another material, another layout of the geometry and so on. */
	variants: number;
	/** What was not finished in time: one object of each kind. Empty if only the last check is missing. */
	missing: T[];
	/** What `frame` never draws, because of its layer, because it is empty or because the game hides it: one object of each kind. */
	notDrawn: T[];
	/** How often `frame` was called, not counting the last time. */
	steps: number;
	/** The longest time the page needed for one step, in milliseconds. */
	longestStep: number;
	/** How many shader programs or pipelines were built. */
	started: number;
	/** `false`: the page had to wait for every shader. See the option, or the browser gives no other way. */
	nonBlocking: boolean;
}

/**
 * Builds the shaders of a game behind the loading screen, so that they do not interrupt the game later. It draws a few objects at a time with
 * the game's own frame function and puts everything back at once. If `frame` throws an exception, the warm-up ends with it.
 *
 * Start the loop of the game after it, and keep the loading screen in front of the canvas until then. A loading bar moves in small jumps
 * meanwhile. In Firefox the picture stops for every shader as long as it is built, also with functions that are called asynchronous, so there
 * everything has to be built before play.
 */
export function warmUp<T>( options: WarmUpOptions<T> ): Promise<WarmUpResult<T>>;

/**
 * For `renderer.compileAsync()` in browsers without `KHR_parallel_shader_compile` (Firefox): there it does not wait, and all shaders block the
 * page together when they are used. With this function they are built in small groups, so the page can go on. The picture still stops for each
 * group. Call it before the renderer is created. `warmUp()` does not need it, it does the same by itself.
 *
 * @param groupTime - Milliseconds the browser may be busy with shaders at a time. Default: 100
 * @returns `false` if it is not possible: WebGL 1 in a browser without the extension.
 */
export function nonBlockingLinks( gl: WebGLRenderingContext | WebGL2RenderingContext, groupTime?: number ): boolean;
