// A frame as the recorder makes it, with everything at zero, except that the GPU finishes one picture in each. For tests that judge frames made by
// hand.

export const frame = ( more ) => ( { t: 0, dt: 10, callback: 0, inside: 0, shader: 0, pipeline: 0, read: 0, readWait: 0, busy: 0, upload: 0, uploadWait: 0, copying: 0, copyWait: 0, still: 0, copy: 0, gpuCopy: 0,
	pauses: 0, strayPauses: 0, pause: 0, timed: null, untimed: 0, stopped: 0, strayStopped: 0, stops: 0, strayStops: 0, held: 0, heldStops: 0, stood: 0, waited: 0, idle: 0, behind: false, older: 0, bytes: 0, builds: 0, fresh: false, creating: false, draws: 1, orders: 1, sealed: 0, dispatches: 0, vertices: 3, strays: 0,
	drew: true, drewAt: 0, marked: true, sent: 0, blind: false, building: 0, drawing: 0, mixed: false, blocked: 0, sending: null, stalled: 0, hidden: false, test: false, lag: 1, end: 0, exact: true, finished: 1, calls: null, old: false, picture: null, ...more } );
