// A small scripted "game" with everything that makes three.js build different shaders. The same code runs with every kind of renderer:
//
//   r128     WebGLRenderer of three.js r128, global script
//   webgl    WebGLRenderer of the current three.js
//   webgl2   WebGPURenderer drawing with WebGL 2
//   webgpu   WebGPURenderer drawing with WebGPU
//
// The camera stands in the middle of a ring of objects and turns around once, so most objects come into view later.
// `play( step )` only depends on `step`: two games that are played the same way show the same pictures.

export const STEPS = 24;

export function createGame( THREE, kind, renderer, { passes = false, transmission = true, build = () => {} } = {} ) {

	const old = kind === 'r128', classic = old || kind === 'webgl';
	const scene = new THREE.Scene(), second = new THREE.Scene(), hidden = [], extra = [], ring = [];

	const srgb = ( texture ) => { if ( old ) texture.encoding = THREE.sRGBEncoding; else texture.colorSpace = THREE.SRGBColorSpace; return texture; };

	const texture = ( pixel, width = 32, height = width ) => {

		const data = new Uint8Array( width * height * 4 );
		for ( let i = 0; i < width * height; i ++ ) data.set( pixel( i % width, Math.floor( i / width ) ), i * 4 );
		const result = new THREE.DataTexture( data, width, height, THREE.RGBAFormat );
		result.needsUpdate = true;
		return result;

	};

	const checker = srgb( texture( ( x, y ) => ( x >> 2 ) + ( y >> 2 ) & 1 ? [ 255, 220, 120, 255 ] : [ 60, 90, 160, 255 ] ) );
	const holes = srgb( texture( ( x, y ) => [ 90, 200, 90, ( x >> 2 ) + ( y >> 2 ) & 1 ? 255 : 0 ] ) );
	const bumps = texture( ( x, y ) => [ 128 + 40 * Math.sin( x ), 128 + 40 * Math.sin( y ), 230, 255 ] );

	// geometry

	const box = new THREE.BoxGeometry( 1.4, 1.4, 1.4 ), ball = new THREE.SphereGeometry( 0.9, 24, 16 );

	const without = ( geometry, ...names ) => { const result = geometry.clone(); for ( const name of names ) result.deleteAttribute( name ); return result; };

	const coloured = ( geometry, size ) => {

		const result = geometry.clone(), { count } = result.attributes.position, data = new Float32Array( count * size );
		for ( let i = 0; i < data.length; i ++ ) data[ i ] = i % size === 3 ? 0.7 : 0.4 + 0.6 * Math.abs( Math.sin( i * 0.7 ) );
		result.setAttribute( 'color', new THREE.BufferAttribute( data, size ) );
		return result;

	};

	const morphing = ( targets, normals ) => {

		const result = ball.clone(), { position, normal } = result.attributes;
		result.morphAttributes.position = [];
		if ( normals ) result.morphAttributes.normal = [];

		for ( let k = 0; k < targets; k ++ ) {

			const moved = position.clone();
			for ( let i = 0; i < moved.count; i ++ ) moved.setY( i, position.getY( i ) * ( 1.2 + k * 0.3 ) );
			result.morphAttributes.position.push( moved );
			if ( normals ) result.morphAttributes.normal.push( normal.clone() );

		}

		return result;

	};

	const skinned = ( material ) => {

		const geometry = new THREE.CylinderGeometry( 0.5, 0.5, 2, 12, 6 ), { position } = geometry.attributes, indexes = [], weights = [];

		for ( let i = 0; i < position.count; i ++ ) {

			const w = ( position.getY( i ) + 1 ) / 2;
			indexes.push( 0, 1, 0, 0 );
			weights.push( 1 - w, w, 0, 0 );

		}

		geometry.setAttribute( 'skinIndex', new THREE.Uint16BufferAttribute( indexes, 4 ) );
		geometry.setAttribute( 'skinWeight', new THREE.Float32BufferAttribute( weights, 4 ) );
		if ( old ) material.skinning = true;

		const root = new THREE.Bone(), tip = new THREE.Bone(), mesh = new THREE.SkinnedMesh( geometry, material );
		root.position.y = - 1;
		tip.position.y = 1;
		root.add( tip );
		mesh.add( root );
		mesh.bind( new THREE.Skeleton( [ root, tip ] ) );
		mesh.userData.move = ( step ) => { tip.rotation.z = Math.sin( step ) * 0.8; };
		return mesh;

	};

	const instanced = ( geometry, material, colours, count = 4 ) => {

		const mesh = new THREE.InstancedMesh( geometry, material, 4 ), matrix = new THREE.Matrix4();

		for ( let i = 0; i < 4; i ++ ) {

			matrix.makeScale( 0.4, 0.4, 0.4 ).setPosition( i % 2 - 0.5, Math.floor( i / 2 ) - 0.5, 0 );
			mesh.setMatrixAt( i, matrix );
			if ( colours ) mesh.setColorAt( i, new THREE.Color().setHSL( i / 4, 0.8, 0.5 ) );

		}

		mesh.count = count;
		return mesh;

	};

	// places an object in the ring

	const add = ( object, parent = scene ) => {

		object.traverse( ( o ) => { if ( o.isMesh && o.userData.noShadow !== true ) { o.castShadow = true; o.receiveShadow = true; } } );
		ring.push( object );
		if ( parent !== null ) parent.add( object );
		return object;

	};

	const mesh = ( geometry, material, parent ) => add( new THREE.Mesh( geometry, material ), parent );
	const standard = ( options ) => new THREE.MeshStandardMaterial( { roughness: 0.5, metalness: 0.2, ...options } );

	// materials

	mesh( ball, standard( { color: 0xcc4444 } ) );
	mesh( box, standard( { map: checker, normalMap: bumps, roughnessMap: checker } ) );
	mesh( coloured( ball, 3 ), standard( { vertexColors: true } ) );
	mesh( without( box, 'normal' ), standard( { color: 0x44cc88, flatShading: true } ) );
	mesh( box, standard( { color: 0xffffff, transparent: true, opacity: 0.6, side: THREE.DoubleSide } ) );
	mesh( box, standard( { map: holes, alphaTest: 0.5, side: THREE.DoubleSide } ) );
	mesh( ball, new THREE.MeshPhysicalMaterial( { color: 0x3344cc, clearcoat: 1, roughness: 0.6 } ) );
	if ( transmission ) mesh( ball, new THREE.MeshPhysicalMaterial( { color: 0xddffff, transmission: 0.9, roughness: 0.2, transparent: old } ) );
	mesh( ball, new THREE.MeshLambertMaterial( { color: 0xcc8844 } ) );
	mesh( ball, new THREE.MeshPhongMaterial( { color: 0x8844cc, shininess: 60 } ) );
	mesh( ball, new THREE.MeshToonMaterial( { color: 0xcccc44 } ) );
	mesh( ball, new THREE.MeshNormalMaterial() );
	mesh( ball, new THREE.MeshBasicMaterial( { map: checker, fog: false, toneMapped: false } ) );
	mesh( ball, new THREE.MeshBasicMaterial( { color: 0xffffff, wireframe: true } ) );
	mesh( box, [ 0, 1, 2, 3, 4, 5 ].map( ( i ) => i % 2 ? standard( { color: 0xaa5522 } ) : new THREE.MeshLambertMaterial( { map: checker } ) ) );
	mesh( ball, standard( { color: 0x22aaaa } ) ).scale.x = - 1;

	// one material, many kinds of geometry and objects

	const shared = standard( { color: 0xaaaaaa } );
	mesh( ball, shared );
	mesh( ball, shared ).scale.x = - 1;
	mesh( box.toNonIndexed(), shared );
	add( instanced( box, shared, false ) );
	add( instanced( box, old ? shared.clone() : shared, true ) ); // r128 draws the wrong shader when these two share a material

	const alsoShared = standard( { vertexColors: true, transparent: true } );
	mesh( coloured( box, 3 ), alsoShared );
	mesh( coloured( box, 4 ), alsoShared );

	// moving geometry

	add( skinned( standard( { color: 0x66bb66 } ) ) ).userData.noShadow = true;
	add( skinned( new THREE.MeshPhongMaterial( { color: 0xbb66bb } ) ) );

	for ( const [ targets, normals ] of [ [ 2, true ], [ 1, false ] ] ) {

		const morphed = mesh( morphing( targets, normals ), standard( { color: 0xbbbb66, ...( old ? { morphTargets: true, morphNormals: normals } : {} ) } ) );
		morphed.userData.move = ( step ) => { morphed.morphTargetInfluences[ 0 ] = 0.5 + 0.5 * Math.sin( step ); if ( targets > 1 ) morphed.morphTargetInfluences[ 1 ] = step > 12 ? 0.3 : 0; };

	}

	if ( old === false ) {

		const material = standard( { color: 0xffffff } ), batched = new THREE.BatchedMesh( 4, 2000, 4000, material );
		const ids = [ box, ball ].map( ( geometry ) => batched.addGeometry( geometry ) );

		for ( let i = 0; i < 4; i ++ ) {

			const id = batched.addInstance( ids[ i % 2 ] );
			batched.setMatrixAt( id, new THREE.Matrix4().makeScale( 0.4, 0.4, 0.4 ).setPosition( i % 2 - 0.5, Math.floor( i / 2 ) - 0.5, 0 ) );
			batched.setColorAt( id, new THREE.Color().setHSL( i / 4, 0.6, 0.6 ) );

		}

		add( batched );

	}

	// sprites, points, lines

	add( new THREE.Sprite( new THREE.SpriteMaterial( { map: checker } ) ) );
	add( new THREE.Sprite( new THREE.SpriteMaterial( { color: 0xff8800, transparent: true, opacity: 0.5 } ) ) );
	add( new THREE.Points( ball, new THREE.PointsMaterial( { color: 0xffffff, size: classic ? 0.1 : 1 } ) ) );
	add( new THREE.Points( coloured( ball, 3 ), new THREE.PointsMaterial( { vertexColors: true, size: classic ? 4 : 1, sizeAttenuation: false } ) ) );
	add( new THREE.Line( without( ball, 'normal', 'uv' ), new THREE.LineBasicMaterial( { color: 0xff4444 } ) ) );
	add( new THREE.LineSegments( without( box, 'normal', 'uv' ).toNonIndexed(), new THREE.LineDashedMaterial( { color: 0x44ff44, dashSize: 0.2, gapSize: 0.1 } ) ) ).computeLineDistances();

	// what users write themselves

	if ( classic ) {

		const lit = standard( { color: 0x5599ff } );
		lit.onBeforeCompile = ( shader ) => {

			shader.uniforms.wave = { value: 0.3 };
			shader.vertexShader = 'uniform float wave;\n' + shader.vertexShader.replace( '#include <begin_vertex>', '#include <begin_vertex>\ntransformed.y += wave * sin( position.x * 4.0 );' );

		};
		mesh( ball, lit );

		mesh( ball, new THREE.ShaderMaterial( {
			uniforms: { tint: { value: new THREE.Color( 0xff66aa ) } },
			vertexShader: 'varying vec3 n; void main() { n = normalMatrix * normal; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
			fragmentShader: 'uniform vec3 tint; varying vec3 n; void main() { gl_FragColor = vec4( tint * ( 0.5 + 0.5 * normalize( n ).y ), 1.0 ); }'
		} ) );

		renderer.localClippingEnabled = true;
		mesh( ball, standard( { color: 0x77ddaa, side: THREE.DoubleSide, clipShadows: true, clippingPlanes: [ new THREE.Plane( new THREE.Vector3( 0, - 1, 0 ), 0.8 ) ] } ) );

		const wobbly = mesh( ball, standard( { color: 0xddaa77 } ) );
		wobbly.customDepthMaterial = new THREE.MeshDepthMaterial( { depthPacking: THREE.RGBADepthPacking, map: holes, alphaTest: 0.5 } );
		wobbly.customDistanceMaterial = new THREE.MeshDistanceMaterial( { map: holes, alphaTest: 0.5 } );

	} else {

		const material = new THREE.MeshStandardNodeMaterial();
		material.colorNode = THREE.vec4( THREE.color( 0x5599ff ), 1 );
		material.positionNode = THREE.positionLocal.add( THREE.vec3( 0, THREE.sin( THREE.positionLocal.x.mul( 4 ) ).mul( 0.3 ), 0 ) );
		mesh( ball, material );

		// recorded once and played back every frame

		const bundle = add( new THREE.BundleGroup() );
		bundle.add( new THREE.Mesh( ball, new THREE.MeshStandardNodeMaterial( { color: 0xaa77dd } ) ), new THREE.Mesh( box, new THREE.MeshPhongNodeMaterial( { color: 0x77aadd } ) ) );
		bundle.children[ 1 ].position.y = 1;

	}

	// not drawn at first

	hidden.push( mesh( ball, standard( { color: 0xff00ff, emissive: 0x220022, emissiveMap: checker } ) ) );
	hidden.push( add( new THREE.Group() ) );
	hidden[ 1 ].add( new THREE.Mesh( box, new THREE.MeshPhongMaterial( { map: checker, transparent: true, opacity: 0.8 } ) ) );
	hidden[ 1 ].children[ 0 ].castShadow = true;
	for ( const object of hidden ) object.visible = false;

	const none = add( instanced( ball, new THREE.MeshLambertMaterial( { color: 0x99ff99 } ), true, 0 ) );
	const range = mesh( ball.clone(), new THREE.MeshLambertMaterial( { map: null, emissive: 0x332200, vertexColors: false, side: THREE.BackSide } ) );
	range.geometry.setDrawRange( 0, 0 );

	const lod = add( new THREE.LOD() );
	[ standard( { map: checker, metalnessMap: checker } ), new THREE.MeshPhongMaterial( { specularMap: checker } ), new THREE.MeshBasicMaterial( { color: 0x888888 } ) ].forEach( ( material, i ) => lod.addLevel( new THREE.Mesh( ball, material ), i * 14 ) );

	// added to the scene while playing

	const car = add( new THREE.Group(), null );
	car.add( new THREE.Mesh( box, standard( { color: 0xeeeeee, bumpMap: checker } ) ), new THREE.Mesh( ball, new THREE.MeshPhongMaterial( { color: 0x222222, bumpMap: checker } ) ) );
	car.children[ 1 ].position.y = 1;
	for ( const part of car.children ) part.castShadow = true;

	const garage = new THREE.Group(), bike = add( new THREE.Mesh( box, new THREE.MeshPhongMaterial( { color: 0x991111, bumpMap: checker, side: THREE.DoubleSide } ) ), garage );
	extra.push( car, bike );

	// lights: every type that can throw shadows

	scene.add( new THREE.HemisphereLight( 0xbbccff, 0x554433, 0.5 ), new THREE.AmbientLight( 0xffffff, 0.2 ) );

	const lights = [ new THREE.DirectionalLight( 0xffffff, old ? 0.4 : 1.5 ), new THREE.SpotLight( 0xffddaa, old ? 0.3 : 200 ), new THREE.PointLight( 0xaaddff, old ? 0.2 : 60 ) ];
	lights[ 0 ].position.set( 6, 14, 4 );
	lights[ 1 ].position.set( - 8, 12, 0 );
	lights[ 1 ].angle = 1;
	lights[ 2 ].position.set( 0, 6, 0 );

	for ( const light of lights ) {

		light.castShadow = true;
		light.shadow.mapSize.set( 256, 256 );
		if ( light.isDirectionalLight ) Object.assign( light.shadow.camera, { left: - 16, right: 16, top: 16, bottom: - 16, far: 40 } );
		scene.add( light );

	}

	// floor, fog, sky, environment

	const floor = new THREE.Mesh( new THREE.PlaneGeometry( 60, 60 ), standard( { color: 0x778877 } ) );
	floor.rotation.x = - Math.PI / 2;
	floor.position.y = - 2;
	floor.receiveShadow = true;
	scene.add( floor );
	scene.fog = new THREE.Fog( 0x99aabb, 8, 40 );

	const sky = srgb( texture( ( x, y ) => [ 90 + y * 4, 130 + 60 * Math.sin( x / 10 ), 200 - y * 2, 255 ], 64, 32 ) );
	sky.mapping = THREE.EquirectangularReflectionMapping;
	sky.magFilter = sky.minFilter = THREE.LinearFilter;
	scene.background = sky;

	if ( old ) {

		const generator = new THREE.PMREMGenerator( renderer );
		scene.environment = generator.fromEquirectangular( sky ).texture;
		generator.dispose();

	} else scene.environment = sky;

	// a second scene, drawn on top

	const sign = new THREE.Mesh( box, new THREE.MeshLambertMaterial( { color: 0xffffff, map: checker } ) ), light = new THREE.DirectionalLight( 0xffffff, 1 );
	light.position.set( 1, 1, 2 );
	const label = new THREE.Sprite( new THREE.SpriteMaterial( { map: holes, depthTest: false } ) );
	label.position.x = 2;
	second.add( sign, light, label );

	const camera = new THREE.PerspectiveCamera( 60, 1.6, 0.1, 100 ), camera2 = new THREE.PerspectiveCamera( 60, 1.6, 0.1, 100 );
	camera2.position.set( 2, - 2.5, 6 );

	ring.forEach( ( object, i ) => {

		const angle = i / ring.length * Math.PI * 2, distance = 9 + i % 3 * 2;
		object.position.set( Math.sin( angle ) * distance, i % 2 * 1.6 - 0.6, - Math.cos( angle ) * distance );
		object.rotation.y = i;

	} );

	for ( const object of ring ) object.userData.move?.( 0 );

	const game = { THREE, scene, second, scenes: [ scene, second ], camera, camera2, lights, extra, hidden, car, floor, renderer };

	build( game );

	// how one frame is drawn

	if ( passes === false ) {

		game.frame = () => {

			renderer.autoClear = true;
			renderer.render( scene, camera );
			renderer.autoClear = false;
			renderer.clearDepth();
			renderer.render( second, camera2 );
			renderer.autoClear = true;

		};

	} else if ( classic ) {

		const composer = game.composer = new THREE.EffectComposer( renderer ), size = renderer.getSize( new THREE.Vector2() ), top = new THREE.RenderPass( second, camera2 );
		top.clear = false;
		top.clearDepth = true;
		composer.addPass( new THREE.RenderPass( scene, camera ) );
		composer.addPass( top );
		composer.addPass( new THREE.UnrealBloomPass( size, 0.4, 0.3, 0.8 ) );
		composer.addPass( old ? new THREE.ShaderPass( THREE.GammaCorrectionShader ) : new THREE.OutputPass() );
		if ( old ) composer.addPass( new THREE.ShaderPass( THREE.FXAAShader ) );
		else composer.addPass( new THREE.FXAAPass() );

		// a pre-pass: everything with the same material, shown on a sprite

		const normals = new THREE.WebGLRenderTarget( 64, 40 ), override = new THREE.MeshNormalMaterial(), shown = new THREE.Sprite( new THREE.SpriteMaterial( { map: normals.texture } ) );
		shown.position.set( 5, 0, 0 );
		shown.scale.set( 1.6, 1, 1 );
		second.add( shown );

		game.frame = () => {

			renderer.setRenderTarget( normals );
			scene.overrideMaterial = override;
			renderer.render( scene, camera );
			scene.overrideMaterial = null;
			renderer.setRenderTarget( null );
			composer.render( 0.016 );

		};

	} else {

		// the way of WebGPURenderer: a pre-pass with normals, ambient occlusion, bloom

		const main = THREE.pass( scene, camera ), top = THREE.pass( second, camera2 ), before = THREE.pass( scene, camera );
		before.setMRT?.( THREE.mrt( { output: THREE.normalView.mul( 0.5 ).add( 0.5 ) } ) );
		const colour = main.getTextureNode(), pipeline = game.pipeline = new ( THREE.RenderPipeline || THREE.PostProcessing )( renderer );
		pipeline.outputNode = colour.add( THREE.bloom( colour, 0.4, 0.3, 0.8 ) ).add( top.getTextureNode().mul( 0.5 ) ).add( before.getTextureNode().mul( 0.05 ) );
		game.frame = () => pipeline.render();

	}

	// the script

	game.play = ( step ) => {

		camera.rotation.y = - step / STEPS * Math.PI * 2;
		for ( const object of ring ) object.userData.move?.( step );
		sign.rotation.set( step / 5, step / 7, 0 );
		if ( step === 3 ) for ( const object of hidden ) object.visible = true;
		if ( step === 5 ) scene.add( ...extra );
		if ( step === 7 ) none.count = 4;
		if ( step === 9 ) range.geometry.setDrawRange( 0, Infinity );
		if ( step >= 11 ) lod.position.setLength( step % 3 * 14 + 3 );
		if ( step === 15 ) scene.remove( car );
		if ( step === 18 ) scene.add( car );
		game.frame();

	};

	return game;

}
