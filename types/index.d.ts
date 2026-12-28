// Types for WhyLag. Written by hand, because the code itself is plain JavaScript (in ../src).

/**
 * What a frame waits for:
 *
 * - `shader`: the page waited for shaders
 * - `building`: the browser was building shaders while the page itself did nothing
 * - `pipeline`: the page waited while creating WebGPU pipelines
 * - `read`: the page asked the GPU and waited for the answer
 * - `upload`: copying data to the GPU
 * - `script`: the page's own JavaScript
 * - `gpu`: the GPU could not keep up
 * - `idle`: nothing was busy with the game, so something else limits the frame rate: the browser, the screen, the game itself, or HTML effects
 *   of the page such as `backdrop-filter`
 * - `outside`: the page was busy outside its frame function: timers, loading, garbage collection, other programs
 */
export type Cause = 'shader' | 'building' | 'pipeline' | 'read' | 'upload' | 'script' | 'gpu' | 'idle' | 'outside';

/** One cause and what it costs. */
export interface CauseShare {
	cause: Cause;
	/**
	 * How much shorter these frames could be without this cause, from 0 to 1. The page and the GPU work at the same time, so the shares
	 * do not add up to 1.
	 */
	share: number;
	/** The same in milliseconds, all these frames together. */
	ms: number;
	/** Number of frames in which it cost more than any other cause. */
	frames: number;
	/** The cause in plain words. */
	what: string;
	/** What usually helps. */
	fix: string;
	/** Something that happened in the same frames: look there first. Empty if there is nothing to add. */
	hint: string;
	/** The browser functions, five at most, in which the page spent this time or waited for the GPU, with milliseconds. Empty if there are none to name. */
	calls: Record<string, number>;
	/** Only for `gpu`: what the page itself did meanwhile, and for how long per frame. That is the next limit. `null`: nothing to tell. */
	next: { cause: Cause; frameMs: number } | null;
}

/** One second of a recording. */
export interface Second {
	/** Its number. The first one is 1. */
	second: number;
	/** Frames that began in this second. All seconds together have as many as the report. */
	frames: number;
	/** The longest of these frames. It can reach into the next seconds. 0 if there is none. */
	longestFrameMs: number;
	/** How much of this second was recorded, up to 1000. It is less in the last one, and if something is missing, see `missing` of the report. */
	recordedMs: number;
	/** Size of the picture in pixels, at the end of this second. `null` if none was drawn. */
	canvas: [ width: number, height: number ] | null;
}

/**
 * Why some time is not in a recording:
 *
 * - `hidden`: the window was hidden, minimised or covered by another one
 * - `unseen`: the game is embedded in another page and was scrolled out of sight
 * - `away`: probably the same, but the browser does not say it. There was no new picture for a long time although nothing was busy
 * - `question`: the page had asked something (`alert`, `confirm`, `prompt`, `print`) and waited for the answer
 * - `test`: `testGpu()` was running
 * - `timing`: the recorder had timed every single call, and that would make these frames look slower than they are
 * - `start`: the page had not shown its first picture yet
 * - `old`: the recording is long, and only its last part is kept
 */
export type Gap = 'hidden' | 'unseen' | 'away' | 'question' | 'test' | 'timing' | 'start' | 'old';

/** What was recorded, in numbers. All lengths are in milliseconds. */
export interface Report {
	/** The cause that matters most. `null`: nothing was too slow, or the browser hides the exact time, see `clockMs`. */
	main: Cause | null;
	/** `true`: the game is slow all the time, see `otherCauses` first. `false`: see `causes` first. */
	steady: boolean;
	/**
	 * `true`: the page orders pictures faster than the GPU finishes them. They pile up, so the player sees old ones. `main` is `gpu` then, or
	 * `building` while shaders are built, even if no frame is long.
	 */
	late: boolean;
	/** Length of all these frames together. Time in a hidden tab does not count, see `missing`. */
	seconds: number;
	/** Number of frames. A few can be left out, see `frames()` of the recorder. */
	frames: number;
	/** Frames that drew something. */
	drawnFrames: number;
	/** Frames that drew something outside a `requestAnimationFrame` callback, for example in a timer. */
	drawnOutside: number;
	/** Frames per second, on average. */
	fps: number;
	/** Pictures per second that the GPU has finished. `null` if the browser cannot tell. */
	gpuFps: number | null;
	/** Middle value of all frame lengths. */
	usualFrameMs: number;
	longestFrameMs: number;
	/** The option `slow` of `diagnose()`: frames longer than this count as slow. */
	slow: number;
	/** Number of slow frames. */
	slowFrames: number;
	/** Length of all slow frames together. */
	slowMs: number;
	/** What made the slow frames long, the most important cause first. */
	causes: CauseShare[];
	/** Average length of the other frames. */
	otherFrameMs: number;
	/** What made the other frames long, the most important cause first. Empty if they were fast enough, see the option `low`. */
	otherCauses: CauseShare[];
	/** Shader programs or pipelines built since the start or the last `reset()`, also if `seconds` was given. */
	shadersBuilt: number;
	/** How many of them had the same text as an earlier one. Only counted in WebGL. */
	shadersBuiltTwice: number;
	/** Frames in which shaders were built. */
	framesWithBuilds: number;
	/** Most data sent to the GPU in one frame. 1 MiB is 1,048,576 bytes. */
	mostUploadedMiB: number;
	/** Draw calls that the page makes in a usual frame: the middle value of all frames that drew something. */
	drawCalls: number;
	/** Objects that these calls draw. One multi-draw call or render bundle can draw many. The copies of instancing count as one. */
	objects: number;
	/** Vertices in a usual frame, counted the same way. */
	vertices: number;
	/** How long after the page had ordered a picture the GPU finished it, middle value. `null` if unknown, for example in WebGL 1. */
	gpuLagMs: number | null;
	/** `false`: nothing was drawn, or the browser cannot tell when the GPU has finished (WebGL 1). */
	gpuMeasured: boolean;
	/**
	 * One step of the browser's clock, if it is too rough to find causes. Some browsers do this to protect against tracking. `main` is `null`
	 * then, and there are no `causes` and `otherCauses`. `null`: the clock is good enough.
	 */
	clockMs: number | null;
	/** Name of the graphics chip. Empty if unknown. */
	gpu: string;
	/** Size of the picture in pixels, at the end. If the game draws into several canvases, the largest one counts. `null` if unknown. */
	canvas: [ width: number, height: number ] | null;
	/**
	 * How the speed changed over time: an entry for every second since the start or the last `reset()`, or for the last ones if `seconds` was given.
	 * Never more than the last 3600.
	 */
	timeline: Second[];
	/**
	 * The stretch that a player would call slow: the first and the last second of it, and its frames per second. That is where three seconds together
	 * have at least a fifth fewer frames than the three fastest ones, and their frames are longer than the option `low`. `null`: there is none.
	 */
	slowest: { from: number; to: number; fps: number } | null;
	/** How many seconds are missing in this recording and why, the most important reason first. Empty if it is nothing worth mentioning. */
	missing: { why: Gap; seconds: number }[];
	/** Last result of `testGpu()`. `null` if it has not run since the start or the last `reset()`. */
	gpuTest: GpuTest | null;
	/** An error in WhyLag itself. The game goes on, but the recording ended there. `null`: there was none. */
	error: string | null;
}

/** One recorded frame. */
export interface Frame {
	/** When it started, in milliseconds. The same clock as `performance.now()`. */
	start: number;
	/** Its length in milliseconds. */
	ms: number;
	/** Where this time went. All parts together are `ms`. */
	parts: Record<Cause, number>;
	/** Draw calls that the page made. */
	drawCalls: number;
	/** Objects that these calls drew, see `Report`. */
	objects: number;
	vertices: number;
	/** Bytes sent to the GPU. */
	uploadedBytes: number;
	shadersBuilt: number;
	/** How long after the page had ordered the picture the GPU finished it, in milliseconds. `null` if unknown. */
	gpuLagMs: number | null;
}

/** What makes the pictures slow, the answer of `testGpu()`. */
export interface GpuTest {
	/** How long one picture takes if everything is drawn as usual, in milliseconds. */
	frameMs: number;
	/**
	 * The same without the HTML effects of the page, for example `backdrop-filter`. Elements that something else covers are hidden completely for this.
	 * `null`: the page has no effects.
	 */
	withoutEffectsMs: number | null;
	/** The same with almost no pixels. */
	withoutPixelsMs: number;
	/** The same with almost no pixels and only one triangle per draw call. */
	oneTriangleMs: number;
	/** The same without any draw call. `null`: not tried, because the game was fast enough by then, or limited by the page itself. */
	withoutDrawsMs: number | null;
	/**
	 * Nothing is drawn, and the browser gets no new picture to show. `null`: not tried, for the same reasons or because this is WebGL 1, or not
	 * possible in this game.
	 */
	withoutPictureMs: number | null;
	/**
	 * What costs the most:
	 *
	 * - `effects`: HTML effects of the page, `text` names the elements and says if nobody can see them
	 * - `pixels`: all that is done for each pixel
	 * - `geometry`: the vertices
	 * - `commands`: the draw calls themselves, whatever they draw
	 * - `compositing`: what else the browser does to show a new picture
	 * - `other`: new data in every frame, compute shaders, or something else that is not a draw call
	 * - `geometry or commands`: these two cannot be told apart in this game
	 * - `null`: the game is fast enough, none of them alone makes much difference, or the test cannot tell, see `unclear` and `faster`
	 */
	main: 'effects' | 'pixels' | 'geometry' | 'commands' | 'compositing' | 'other' | 'geometry or commands' | null;
	/** The times change so much from one round to the next that the test cannot tell. `main` is `null` then. */
	unclear: boolean;
	/**
	 * The game was faster during the test than where the recording was slow, so the test does not show what made it slow there. `main` is `null` then.
	 * `text` has both times, and what costs the most in the faster scene.
	 */
	faster: boolean;
	/** How much shorter a frame would be without each of them, from 0 to 1. They do not add up to 1. `null`: not measured, or the test cannot tell. */
	shares: { effects: number | null; pixels: number; geometry: number | null; commands: number | null; compositing: number | null; other: number | null };
	/** The result in plain words. */
	text: string;
	/** The numbers behind the answer, for bug reports. What is in it can change with any version. */
	measured: Record<string, unknown>;
}

export interface DiagnoseOptions {
	/** Frames longer than this many milliseconds count as slow. Default: 50 */
	slow?: number | undefined;
	/**
	 * If the other frames take longer than this many milliseconds on average, the report explains them as well. A faster game is fast enough
	 * for testGpu(), so it names nothing. Default: 20
	 */
	low?: number | undefined;
}

export interface GpuTestOptions {
	/** How often the steps are repeated, up to twice as often if the times change too much to tell. Default: 2 */
	rounds?: number | undefined;
	/** Length of one step. It is longer in a slow game, because 8 frames are needed. Default: 0.5 */
	seconds?: number | undefined;
	/**
	 * If the game is faster now than where the recording was slow, wait up to so many seconds until it is as slow again. Nothing is changed meanwhile, and
	 * the recording goes on. After that time, the test runs all the same. Default: 0
	 */
	wait?: number | undefined;
	/** Called with `true` if the test has to wait, and with `false` when it begins after that. */
	onWait?: ( ( isWaiting: boolean ) => void ) | undefined;
}

/** The running recorder. */
export interface Scope {
	/** The answer in numbers. `seconds`: only the last part of the recording. */
	report: ( seconds?: number ) => Report;
	/** The answer in plain words, several lines. `seconds`: only the last part of the recording. */
	text: ( seconds?: number ) => string;
	/**
	 * The recorded frames, the oldest first. `seconds`: only the last part of the recording. The frames of `testGpu()` are left out, and a few
	 * others in which the recorder has timed every single WebGL or WebGPU call, because that takes time itself.
	 */
	frames: ( seconds?: number ) => Frame[];
	/**
	 * Finds out what makes the pictures slow, by leaving work out: the game is drawn normally, without the HTML effects of the page, with
	 * almost no pixels, and with one triangle per draw call as well. If that does not explain it, also without any draw call, and without a new
	 * picture for the browser to show. Takes up to ten seconds, longer if the game is very slow or if the times change much. The picture is
	 * wrong meanwhile, and parts that the game draws only once can stay wrong until the page is loaded again.
	 *
	 * Start it while the game is slow, or let it wait for that. In a faster scene, something else can cost the most.
	 *
	 * The promise fails if the game does not draw during the test, for example in a hidden tab, and after `stop()`.
	 */
	testGpu: ( options?: GpuTestOptions ) => Promise<GpuTest>;
	/** Forgets everything so far and goes on recording. */
	reset: () => void;
	/** Ends the recording and puts the functions of the browser back. */
	stop: () => void;
}

/**
 * Starts to record why the game stutters. Call it in the page, or in the worker that draws. A second call returns the running recorder.
 *
 *     const scope = diagnose();
 *     // ...play...
 *     console.log( scope.text() );
 */
export function diagnose( options?: DiagnoseOptions ): Scope;

export interface PanelOptions extends DiagnoseOptions {
	/** How far the panel looks back. Default: 20 */
	seconds?: number | undefined;
}

export interface Panel {
	/** The running recorder. */
	scope: Scope;
	/** Removes the panel and ends the recording. */
	close: () => void;
}

/** Shows the answer on top of the page and refreshes it every two seconds. */
export function showPanel( options?: PanelOptions ): Panel;

export interface PacingOptions {
	/** So many frames may wait for the GPU at most. While two are enough to keep it busy, it is two. Default: 3 */
	maxFrames?: number | undefined;
}

export interface Pacing {
	/** How often the game loop was held back so far. */
	readonly skipped: number;
	/** Puts the functions of the browser back. */
	stop: () => void;
}

/**
 * Keeps the queue of the GPU short, so that the game reacts faster when the GPU is too slow. Call it before the game starts its loop.
 *
 * It does not make the GPU faster. It needs WebGL 2 or WebGPU, and leaves WebGL games in Firefox alone: there the queue is short anyway.
 */
export function paceFrames( options?: PacingOptions ): Pacing;
