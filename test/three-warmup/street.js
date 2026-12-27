// A game world of realistic size, only for measuring time: a street with about 600 objects and 40 different materials like those of glTF
// models, trees, walkers, rain, shadows, fog, an environment map and bloom. The camera drives through it by the clock, so other kinds of
// objects come into view all the time. Some cars are added on the way.

export function createStreet( THREE, { old, classic }, renderer ) {

	const length = 300, kinds = 40, scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera( 60, renderer.domElement.width / renderer.domElement.height, 0.1, 70 );

	const srgb = ( texture ) => { if ( old ) texture.encoding = THREE.sRGBEncoding; else texture.colorSpace = THREE.SRGBColorSpace; return texture; };

	const texture = ( pixel, size = 256 ) => {

		const data = new Uint8Array( size * size * 4 );
		for ( let i = 0; i < size * size; i ++ ) data.set( pixel( i % size, Math.floor( i / size ) ), i * 4 );
		const result = new THREE.DataTexture( data, size, size, THREE.RGBAFormat );
		Object.assign( result, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, needsUpdate: true } );
		return result;

	};

	const bricks = srgb( texture( ( x, y ) => y % 16 < 2 || ( x + ( y >> 4 & 1 ) * 16 ) % 32 < 2 ? [ 210, 205, 195, 255 ] : [ 190 + x % 7 * 8, 150 + y % 5 * 8, 130, 255 ] ) );
	const holes = srgb( texture( ( x, y ) => [ 120, 190, 110, x % 32 < 24 && y % 32 < 24 ? 255 : 0 ] ) );
	const windows = srgb( texture( ( x, y ) => x % 64 > 40 && y % 64 > 30 ? [ 255, 210, 120, 255 ] : [ 0, 0, 0, 255 ] ) );
	const bumps = texture( ( x, y ) => [ 128 + ( y % 16 < 2 ? 50 : 0 ), 128 + ( x % 32 < 2 ? 50 : 0 ), 235, 255 ] );
	const rough = texture( ( x, y ) => [ 255, 120 + ( x ^ y ) % 100, ( x >> 5 ) + ( y >> 5 ) & 1 ? 200 : 30, 255 ] );

	const materials = Array.from( { length: kinds }, ( _, i ) => {

		const material = new THREE[ i % 10 === 9 ? 'MeshPhysicalMaterial' : 'MeshStandardMaterial' ]( { color: new THREE.Color().setHSL( i * 0.37 % 1, 0.4, 0.6 ), roughness: 0.6, metalness: 0.2 } );
		if ( i % 4 !== 3 ) material.map = bricks;
		if ( i % 2 === 0 ) material.normalMap = bumps;
		if ( i % 3 === 0 ) material.roughnessMap = material.metalnessMap = rough;
		if ( i % 5 === 0 ) { material.emissiveMap = windows; material.emissive.set( 0xffffff ); }
		if ( i % 7 === 0 ) material.aoMap = rough;
		if ( i % 8 === 5 ) material.vertexColors = true;
		if ( i % 8 === 6 ) { material.map = holes; material.alphaTest = 0.5; }
		if ( i % 8 === 7 ) { material.transparent = true; material.opacity = 0.6; }
		if ( i % 4 === 2 ) material.side = THREE.DoubleSide;
		if ( i % 9 === 4 ) material.flatShading = true;
		if ( i % 10 === 9 ) material.clearcoat = 1;
		return material;

	} );

	const complete = ( geometry ) => {

		const { position, uv } = geometry.attributes;
		geometry.setAttribute( 'color', new THREE.BufferAttribute( new Float32Array( position.count * 3 ).fill( 0.8 ), 3 ) );
		if ( old ) geometry.setAttribute( 'uv2', uv );
		return geometry;

	};

	const shapes = [ new THREE.BoxGeometry( 4, 8, 5 ), new THREE.CylinderGeometry( 2, 2, 6, 24 ), new THREE.ConeGeometry( 3.2, 3, 4 ), new THREE.SphereGeometry( 1.2, 32, 20 ), new THREE.TorusKnotGeometry( 0.8, 0.25, 100, 12 ) ].map( complete );

	const add = ( object, x, y, z ) => { object.position.set( x, y, z ); object.castShadow = object.receiveShadow = true; scene.add( object ); return object; };

	// houses with a roof and a thing in front of them. Kind i is seen for the first time after i / 40 of the way.

	for ( let i = 0; i < 196; i ++ ) {

		const z = - 8 - ( i >> 1 ) / 98 * length, newest = Math.floor( ( i >> 1 ) / 98 * kinds ), side = i % 2 ? 1 : - 1;
		const kind = ( age ) => materials[ Math.max( 0, newest - age * 3 ) ];
		add( new THREE.Mesh( shapes[ i >> 1 & 1 ], kind( i & 1 ) ), side * 9, 3, z );
		add( new THREE.Mesh( shapes[ 2 ], kind( 2 + i % 5 ) ), side * 9, 8, z );
		add( new THREE.Mesh( shapes[ 3 + ( i >> 2 & 1 ) ], kind( 1 + i % 3 ) ), side * 5.5, 1, z + 2 );

	}

	const ground = add( new THREE.Mesh( complete( new THREE.PlaneGeometry( 60, length + 80, 10, 50 ) ), new THREE.MeshStandardMaterial( { color: 0x777777, roughnessMap: rough } ) ), 0, 0, - length / 2 );
	ground.rotation.x = - Math.PI / 2;
	ground.castShadow = false;

	// trees

	const trunks = new THREE.InstancedMesh( new THREE.CylinderGeometry( 0.15, 0.2, 2.5, 8 ), new THREE.MeshStandardMaterial( { color: 0x664422, normalMap: bumps } ), 150 );
	const crowns = new THREE.InstancedMesh( new THREE.IcosahedronGeometry( 1.1, 2 ), new THREE.MeshStandardMaterial( { flatShading: true } ), 150 ), at = new THREE.Matrix4();

	for ( let i = 0; i < 150; i ++ ) {

		const x = i % 2 ? 7 : - 7, z = - i * 2;
		trunks.setMatrixAt( i, at.setPosition( x, 1.2, z ) );
		crowns.setMatrixAt( i, at.setPosition( x, 3.1, z ) );
		crowns.setColorAt( i, new THREE.Color().setHSL( 0.25 + i % 7 / 60, 0.5, 0.4 ) );

	}

	for ( const trees of [ trunks, crowns ] ) { add( trees, 0, 0, 0 ); trees.frustumCulled = false; }

	// walkers, seen after a third of the way

	const walkers = Array.from( { length: 4 }, ( _, i ) => {

		const geometry = new THREE.CylinderGeometry( 0.25, 0.3, 1.8, 12, 6 ), { position } = geometry.attributes, index = [], weight = [];
		for ( let k = 0; k < position.count; k ++ ) { const w = Math.min( 1, Math.max( 0, position.getY( k ) / 1.8 + 0.5 ) ); index.push( 0, 1, 0, 0 ); weight.push( 1 - w, w, 0, 0 ); }
		geometry.setAttribute( 'skinIndex', new THREE.Uint16BufferAttribute( index, 4 ) );
		geometry.setAttribute( 'skinWeight', new THREE.Float32BufferAttribute( weight, 4 ) );
		const mesh = new THREE.SkinnedMesh( geometry, new THREE.MeshStandardMaterial( { color: 0xaa6644 + i * 40, ...( old ? { skinning: true } : {} ) } ) ), hip = new THREE.Bone(), head = new THREE.Bone();
		hip.position.y = - 0.9;
		head.position.y = 1;
		hip.add( head );
		mesh.add( hip );
		mesh.bind( new THREE.Skeleton( [ hip, head ] ) );
		mesh.userData.head = head;
		return add( mesh, i % 2 ? 4 : - 4, 0.9, - length / 3 - i * 6 );

	} );

	// rain and the light of street lamps

	const drops = new THREE.BufferGeometry();
	drops.setAttribute( 'position', new THREE.Float32BufferAttribute( Array.from( { length: 3000 }, ( _, i ) => Math.sin( i * 12.9898 ) * 43758.5453 % 1 * ( i % 3 === 1 ? 6 : 20 ) + ( i % 3 === 1 ? 6 : 0 ) ), 3 ) );
	const rain = new THREE.Points( drops, new THREE.PointsMaterial( { color: 0xbbccff, size: classic ? 0.05 : 1, transparent: true, opacity: 0.6 } ) );
	rain.frustumCulled = false;
	scene.add( rain );

	for ( let i = 0; i < 20; i ++ ) {

		const lamp = new THREE.Sprite( new THREE.SpriteMaterial( { color: 0xffeeaa, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false } ) );
		lamp.position.set( i % 2 ? 4 : - 4, 5, - 60 - i * 12 );
		scene.add( lamp );

	}

	// light

	const sun = new THREE.DirectionalLight( 0xfff0dd, old ? 0.8 : 2.5 );
	sun.position.set( 15, 30, 10 );
	sun.castShadow = true;
	sun.shadow.mapSize.set( 2048, 2048 );
	Object.assign( sun.shadow.camera, { left: - 30, right: 30, top: 40, bottom: - 40, near: 1, far: 100 } );
	const lamps = [ 0xffaa66, 0x66aaff ].map( ( color, i ) => { const light = new THREE.PointLight( color, old ? 0.6 : 60, 30 ); light.position.set( i ? 4 : - 4, 4, 0 ); return light; } );
	scene.add( sun, sun.target, new THREE.HemisphereLight( 0xbbccff, 0x443322, old ? 0.4 : 1 ), ...lamps );

	const sky = srgb( texture( ( x, y ) => [ 90 + y / 4, 120 + y / 4, 160 + y / 5, 255 ] ) );
	sky.mapping = THREE.EquirectangularReflectionMapping;
	scene.background = new THREE.Color( 0xa8c0d8 );
	scene.fog = new THREE.Fog( 0xa8c0d8, 25, 70 );
	if ( old ) { const generator = new THREE.PMREMGenerator( renderer ); scene.environment = generator.fromEquirectangular( sky ).texture; generator.dispose(); } else scene.environment = sky;

	// cars that are added on the way

	const cars = Array.from( { length: 5 }, ( _, i ) => {

		const car = new THREE.Group(), body = new THREE.Mesh( new THREE.BoxGeometry( 1.8, 0.8, 4 ), new THREE.MeshPhysicalMaterial( { color: 0xcc2222 + i * 3000, metalness: 0.6, roughness: 0.3, clearcoat: 1, normalMap: i % 2 ? bumps : null } ) );
		const glass = new THREE.Mesh( new THREE.BoxGeometry( 1.5, 0.6, 2 ), new THREE.MeshPhysicalMaterial( { color: 0x223344, transparent: true, opacity: 0.5, roughness: 0.1, clearcoat: i % 2 } ) );
		body.position.y = 0.7;
		glass.position.y = 1.3;
		body.castShadow = true;
		car.add( body, glass );
		return car;

	} );

	let frame = () => renderer.render( scene, camera );

	if ( classic ) {

		const composer = new THREE.EffectComposer( renderer );
		composer.addPass( new THREE.RenderPass( scene, camera ) );
		composer.addPass( new THREE.UnrealBloomPass( new THREE.Vector2( renderer.domElement.width, renderer.domElement.height ), 0.3, 0.4, 0.9 ) );
		composer.addPass( old ? new THREE.ShaderPass( THREE.GammaCorrectionShader ) : new THREE.OutputPass() );
		frame = () => composer.render( 0.016 );

	} else {

		const color = THREE.pass( scene, camera ).getTextureNode(), pipeline = new THREE.RenderPipeline( renderer );
		pipeline.outputNode = color.add( THREE.bloom( color, 0.3, 0.4, 0.9 ) );
		frame = () => pipeline.render();

	}

	return {

		scene, camera, frame, extra: cars,

		/** part: how far the drive has got, from 0 to 1 */
		place( part ) {

			const z = - part * ( length - 30 );
			camera.position.set( Math.sin( part * 20 ), 2.2, z );
			camera.rotation.y = 0.3 * Math.sin( part * 12 );
			rain.position.z = z;
			sun.position.z = z + 10;
			sun.target.position.z = z - 15;
			lamps.forEach( ( light, i ) => { light.position.z = z - 8 - i * 10; } );
			walkers.forEach( ( { userData: { head } }, i ) => { head.rotation.z = 0.3 * Math.sin( part * 60 + i ); } );
			cars.forEach( ( car, i ) => { if ( part >= ( i + 1 ) / 7 ) { if ( car.parent === null ) scene.add( car ); car.position.set( i % 2 ? 2 : - 2, 0, z - 12 - i * 3 ); } } );

		}

	};

}
