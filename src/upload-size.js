/**
 * How many bytes a call hands to the GPU. Games made with Unity or Godot pass their whole memory together with an offset and a length, so
 * the size of the array alone would be far too much. Pictures count with their size in the texture.
 */

const COMPONENTS = { 0x1902: 1, 0x1903: 1, 0x1906: 1, 0x1907: 3, 0x1908: 4, 0x1909: 1, 0x190A: 2, 0x8227: 2, 0x8228: 2, 0x8C40: 3, 0x8C42: 4, 0x8D94: 1, 0x8D98: 3, 0x8D99: 4 };
const TYPES = { 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x140B: 2, 0x8D61: 2 };
const PACKED = { 0x8033: 2, 0x8034: 2, 0x8363: 2, 0x8368: 4, 0x8C3B: 4, 0x8C3E: 4, 0x84FA: 4, 0x8DAD: 8 }; // one value for the whole pixel

const pixelBytes = ( format, type ) => PACKED[ type ] || ( COMPONENTS[ format ] || 4 ) * ( TYPES[ type ] || 1 );

/** `offset` and `length` count elements of the array. A length of 0 or none means everything behind the offset. */
export const arrayBytes = ( data, offset = 0, length = 0 ) => {

	if ( ! data || ! ( data.byteLength > 0 ) ) return 0; // nothing, or a place in a buffer that is on the GPU already
	const unit = data.BYTES_PER_ELEMENT || 1, left = Math.max( 0, data.byteLength - offset * unit );
	return length > 0 ? Math.min( left, length * unit ) : left;

};

const imageBytes = ( width, height, depth, format, type, data, offset ) => {

	if ( ! data || typeof data !== 'object' ) return 0;
	const bytes = width * height * depth * pixelBytes( format, type );
	return data.byteLength >= 0 ? Math.min( bytes, arrayBytes( data, offset ) ) : bytes;

};

const pictureBytes = ( source, format, type ) => {

	const width = source.displayWidth || source.videoWidth || source.naturalWidth || source.width, height = source.displayHeight || source.videoHeight || source.naturalHeight || source.height;
	return width * height * pixelBytes( format, type );

};

const rowsOfBlock = ( format ) => /^(bc|etc2|eac)/.test( format ) ? 4 : Number( /^astc-\d+x(\d+)/.exec( format )?.[ 1 ] ?? 1 ); // compressed textures

const extent = ( size ) => Symbol.iterator in size ? [ ...size ] : [ size.width, size.height, size.depthOrArrayLayers ];

/** Function name -> size, from the arguments of the call. The names are different in WebGL and WebGPU. */
export const uploadSize = {

	bufferData: ( a ) => arrayBytes( a[ 1 ], a[ 3 ], a[ 4 ] ),
	bufferSubData: ( a ) => arrayBytes( a[ 2 ], a[ 3 ], a[ 4 ] ),
	texImage2D: ( a ) => a.length < 9 ? pictureBytes( a[ 5 ], a[ 3 ], a[ 4 ] ) : imageBytes( a[ 3 ], a[ 4 ], 1, a[ 6 ], a[ 7 ], a[ 8 ], a[ 9 ] ),
	texSubImage2D: ( a ) => a.length < 9 ? pictureBytes( a[ 6 ], a[ 4 ], a[ 5 ] ) : imageBytes( a[ 4 ], a[ 5 ], 1, a[ 6 ], a[ 7 ], a[ 8 ], a[ 9 ] ),
	texImage3D: ( a ) => imageBytes( a[ 3 ], a[ 4 ], a[ 5 ], a[ 7 ], a[ 8 ], a[ 9 ], a[ 10 ] ),
	texSubImage3D: ( a ) => imageBytes( a[ 5 ], a[ 6 ], a[ 7 ], a[ 8 ], a[ 9 ], a[ 10 ], a[ 11 ] ),
	compressedTexImage2D: ( a ) => arrayBytes( a[ 6 ], a[ 7 ], a[ 8 ] ),
	compressedTexSubImage2D: ( a ) => arrayBytes( a[ 7 ], a[ 8 ], a[ 9 ] ),
	compressedTexImage3D: ( a ) => arrayBytes( a[ 7 ], a[ 8 ], a[ 9 ] ),
	compressedTexSubImage3D: ( a ) => arrayBytes( a[ 9 ], a[ 10 ], a[ 11 ] ),

	writeBuffer: ( a ) => a[ 4 ] === 0 ? 0 : arrayBytes( a[ 2 ], a[ 3 ], a[ 4 ] ),
	writeTexture: ( a ) => {

		const { offset = 0, bytesPerRow, rowsPerImage } = a[ 2 ] || {}, [ , height = 1, depth = 1 ] = extent( a[ 3 ] ), left = a[ 1 ].byteLength - offset;
		return bytesPerRow === undefined ? left : Math.min( left, bytesPerRow * ( rowsPerImage ?? Math.ceil( height / rowsOfBlock( a[ 0 ]?.texture?.format ) ) ) * depth );

	},
	copyExternalImageToTexture: ( a ) => {

		const [ width, height = 1, depth = 1 ] = extent( a[ 2 ] );
		return width * height * depth * 4;

	}

};
