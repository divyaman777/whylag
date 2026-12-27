// Counts what a page lets the browser build. Has to run before three.js. It only listens, nothing is changed.
//
//   built    shader programs (WebGL) or pipelines (WebGPU) that were created
//   used     the same ones, when they are made active for the first time
//   drawn    the same ones, when something is drawn with them for the first time: only then do graphics drivers finish the work
//   states   programs drawn for the first time with another kind of target, blending or vertex layout. On a Mac, the first draw to another
//            kind of target or with blending took as long as the very first one (measured in Chrome, Firefox and Safari).
//            A WebGPU pipeline contains all that, so there it equals `drawn`.
//
// `COUNT.asked` is something else: how often a page asked whether a WebGL shader is ready.
//
// A game that does not stutter because of shaders keeps all of them at 0 while it is played. `COUNT.last` tells what the last one was,
// `COUNT.simple = true` leaves out `states`, which needs many questions for every draw.

( () => {

	const names = [ 'built', 'used', 'drawn', 'states' ];
	const count = globalThis.COUNT = { built: 0, used: 0, drawn: 0, states: 0, asked: 0, last: '', simple: false };
	const known = new WeakMap(); // program or pipeline -> what happened to it already
	const active = new WeakMap(); // context or pass -> its active program or pipeline

	count.take = () => Object.fromEntries( names.map( ( name ) => [ name, count[ name ] ] ) );
	count.since = ( start ) => Object.fromEntries( names.map( ( name ) => [ name, count[ name ] - start[ name ] ] ) );

	const wrap = ( owner, name, before ) => {

		const original = owner[ name ];
		if ( typeof original === 'function' ) owner[ name ] = function ( ...args ) { before( this, args ); return original.apply( this, args ); };

	};

	const add = ( thing ) => { known.set( thing, { used: false, drawn: false, states: new Set() } ); return thing; };

	const use = ( owner, thing ) => {

		active.set( owner, thing );
		const entry = thing && known.get( thing );
		if ( entry && entry.used === false ) { entry.used = true; count.used ++; }

	};

	const describe = ( gl, thing ) => gl.getAttachedShaders === undefined ? thing.label
		: ( gl.getAttachedShaders( thing ) || [] ).flatMap( ( shader ) => gl.getShaderSource( shader ).match( /#define (SHADER_NAME \S+|(USE|MAP|DEPTH)_\w+|\w+_SIDED)/g ) || [ 'no names' ] ).map( ( text ) => text.slice( 8 ) ).join( ' ' );

	const draw = ( owner, number, state ) => {

		const thing = active.get( owner ), entry = known.get( thing );
		if ( entry === undefined || ! ( number > 0 ) ) return;
		if ( entry.drawn === false ) { entry.drawn = true; count.drawn ++; }
		if ( count.simple ) return;
		const key = state( entry );
		if ( entry.states.has( key ) ) return;
		const before = [ ...entry.states ];
		count.last = `${ describe( owner, thing ) } drawn with ${ key }, before with ${ before.join( ' and ' ) || 'nothing' }`;
		entry.states.add( key );
		count.states ++;

	};

	// WebGL

	const formats = new WeakMap(); // texture or renderbuffer -> its format
	const targets = new WeakMap(); // framebuffer -> formats of everything attached to it

	// Every question to the browser takes a moment, and there would be some fifty for each draw. So the answers are kept until something is
	// called that can change them.

	const outputs = new WeakMap(); // context -> text about target and blending
	const layouts = new WeakMap(); // vertex array object, or the context for the usual one -> Map: program -> text about its attributes
	const arrays = new WeakMap(); // context -> its active vertex array object

	const askOutput = ( gl ) => {

		const framebuffer = gl.getParameter( gl.FRAMEBUFFER_BINDING );
		const blending = gl.isEnabled( gl.BLEND ) ? [ gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB, gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA, gl.BLEND_EQUATION_RGB, gl.BLEND_EQUATION_ALPHA ].map( ( name ) => gl.getParameter( name ) ) : [];
		return [ framebuffer === null ? 'canvas' : [ ...( targets.get( framebuffer ) || [] ) ].sort().join(), gl.getParameter( gl.COLOR_WRITEMASK ).join(), blending.join() ].join( '|' );

	};

	const askLayout = ( gl, program, entry ) => {

		entry.locations ??= Array.from( { length: gl.getProgramParameter( program, gl.ACTIVE_ATTRIBUTES ) }, ( _, i ) => gl.getAttribLocation( program, gl.getActiveAttrib( program, i ).name ) ).filter( ( i ) => i >= 0 );

		return entry.locations.map( ( i ) => {

			const ask = ( name ) => gl.getVertexAttrib( i, name );
			return ask( gl.VERTEX_ATTRIB_ARRAY_ENABLED ) ? [ i, ask( gl.VERTEX_ATTRIB_ARRAY_SIZE ), ask( gl.VERTEX_ATTRIB_ARRAY_TYPE ), ask( gl.VERTEX_ATTRIB_ARRAY_NORMALIZED ), ask( gl.VERTEX_ATTRIB_ARRAY_STRIDE ), ask( gl.VERTEX_ATTRIB_ARRAY_DIVISOR ) ].join() : i;

		} ).join( ' ' );

	};

	const glState = ( gl ) => ( entry ) => {

		const program = active.get( gl ), array = gl.bindVertexArray === undefined ? {} : arrays.get( gl ) || gl; // {}: nothing is kept in WebGL 1
		if ( layouts.has( array ) === false ) layouts.set( array, new Map() );
		const layout = layouts.get( array );
		if ( layout.has( program ) === false ) layout.set( program, askLayout( gl, program, entry ) );
		if ( outputs.has( gl ) === false ) outputs.set( gl, askOutput( gl ) );
		return `${ outputs.get( gl ) }|${ layout.get( program ) }`;

	};

	for ( const Context of [ globalThis.WebGL2RenderingContext, globalThis.WebGLRenderingContext ] ) {

		if ( Context === undefined ) continue;
		const { prototype } = Context, bound = ( gl, target ) => gl.getParameter( target === gl.RENDERBUFFER ? gl.RENDERBUFFER_BINDING : target === gl.TEXTURE_2D ? gl.TEXTURE_BINDING_2D : target === gl.TEXTURE_3D ? gl.TEXTURE_BINDING_3D : target === gl.TEXTURE_2D_ARRAY ? gl.TEXTURE_BINDING_2D_ARRAY : gl.TEXTURE_BINDING_CUBE_MAP );

		wrap( prototype, 'linkProgram', ( gl, [ program ] ) => { count.built ++; if ( count.simple === false ) count.last = describe( gl, program ); add( program ); } );
		wrap( prototype, 'useProgram', ( gl, [ program ] ) => use( gl, program ) );
		wrap( prototype, 'getProgramParameter', ( gl, [ , name ] ) => { if ( name === 0x91B1 ) count.asked ++; } );
		wrap( prototype, 'drawArrays', ( gl, [ , , n ] ) => draw( gl, n, glState( gl ) ) );
		wrap( prototype, 'drawElements', ( gl, [ , n ] ) => draw( gl, n, glState( gl ) ) );
		wrap( prototype, 'drawArraysInstanced', ( gl, [ , , n, m ] ) => draw( gl, n * m, glState( gl ) ) );
		wrap( prototype, 'drawElementsInstanced', ( gl, [ , n, , , m ] ) => draw( gl, n * m, glState( gl ) ) );

		for ( const name of [ 'bindFramebuffer', 'deleteFramebuffer', 'framebufferTexture2D', 'framebufferTextureLayer', 'framebufferRenderbuffer', 'enable', 'disable', 'blendFunc', 'blendFuncSeparate', 'blendEquation', 'blendEquationSeparate', 'colorMask' ] ) wrap( prototype, name, ( gl ) => outputs.delete( gl ) );
		for ( const name of [ 'enableVertexAttribArray', 'disableVertexAttribArray', 'vertexAttribPointer', 'vertexAttribIPointer', 'vertexAttribDivisor' ] ) wrap( prototype, name, ( gl ) => layouts.delete( arrays.get( gl ) || gl ) );
		wrap( prototype, 'bindVertexArray', ( gl, [ array ] ) => arrays.set( gl, array ) );
		wrap( prototype, 'deleteVertexArray', ( gl, [ array ] ) => { if ( arrays.get( gl ) === array ) arrays.delete( gl ); } );

		const setFormat = ( gl, target, ...format ) => { const thing = bound( gl, target ); if ( thing !== null ) formats.set( thing, format.join() ); };
		wrap( prototype, 'texImage2D', ( gl, [ target, , format, a, b, , , type ] ) => { if ( type !== undefined ) setFormat( gl, target, format, type ); } );
		wrap( prototype, 'texImage3D', ( gl, [ target, , format, , , , , , type ] ) => setFormat( gl, target, format, type ) );
		wrap( prototype, 'texStorage2D', ( gl, [ target, , format ] ) => setFormat( gl, target, format ) );
		wrap( prototype, 'texStorage3D', ( gl, [ target, , format ] ) => setFormat( gl, target, format ) );
		wrap( prototype, 'renderbufferStorage', ( gl, [ target, format ] ) => setFormat( gl, target, format ) );
		wrap( prototype, 'renderbufferStorageMultisample', ( gl, [ target, samples, format ] ) => setFormat( gl, target, format, samples ) );

		const attach = ( gl, target, point, thing ) => {

			const framebuffer = target === gl.READ_FRAMEBUFFER ? null : gl.getParameter( gl.FRAMEBUFFER_BINDING );
			if ( framebuffer === null ) return;
			if ( targets.has( framebuffer ) === false ) targets.set( framebuffer, new Set() );
			const list = targets.get( framebuffer );
			for ( const entry of list ) if ( entry.startsWith( point + ':' ) ) list.delete( entry );
			if ( thing ) list.add( `${ point }:${ formats.get( thing ) }` );

		};

		wrap( prototype, 'framebufferTexture2D', ( gl, [ target, point, , texture ] ) => attach( gl, target, point, texture ) );
		wrap( prototype, 'framebufferTextureLayer', ( gl, [ target, point, texture ] ) => attach( gl, target, point, texture ) );
		wrap( prototype, 'framebufferRenderbuffer', ( gl, [ target, point, , buffer ] ) => attach( gl, target, point, buffer ) );

		const { getExtension } = prototype, wrapped = new WeakSet();

		prototype.getExtension = function ( name ) {

			const gl = this, extension = getExtension.call( gl, name );

			if ( name === 'WEBGL_multi_draw' && extension !== null && wrapped.has( extension ) === false ) {

				wrapped.add( extension );
				for ( const [ method, draws ] of [ [ 'multiDrawArraysWEBGL', 5 ], [ 'multiDrawElementsWEBGL', 6 ], [ 'multiDrawArraysInstancedWEBGL', 7 ], [ 'multiDrawElementsInstancedWEBGL', 8 ] ] ) wrap( extension, method, ( _, args ) => draw( gl, args[ draws ], glState( gl ) ) );

			}

			return extension;

		};

	}

	// WebGPU

	if ( globalThis.GPUDevice !== undefined ) {

		const { prototype } = GPUDevice;

		for ( const name of [ 'createRenderPipeline', 'createComputePipeline', 'createRenderPipelineAsync', 'createComputePipelineAsync' ] ) {

			const original = prototype[ name ];
			prototype[ name ] = function ( ...args ) { count.built ++; const result = original.apply( this, args ); return result.then ? result.then( add ) : add( result ); };

		}

		for ( const Pass of [ globalThis.GPURenderPassEncoder, globalThis.GPURenderBundleEncoder, globalThis.GPUComputePassEncoder ] ) {

			if ( Pass === undefined ) continue;
			wrap( Pass.prototype, 'setPipeline', ( pass, [ pipeline ] ) => use( pass, pipeline ) );
			for ( const name of [ 'draw', 'drawIndexed' ] ) wrap( Pass.prototype, name, ( pass, [ n, m = 1 ] ) => draw( pass, n * m, () => 'one' ) );
			for ( const name of [ 'drawIndirect', 'drawIndexedIndirect', 'dispatchWorkgroups', 'dispatchWorkgroupsIndirect' ] ) wrap( Pass.prototype, name, ( pass ) => draw( pass, 1, () => 'one' ) );

		}

	}

} )();
