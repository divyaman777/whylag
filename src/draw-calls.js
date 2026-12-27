/**
 * The drawing functions of WebGL and its extensions, and which of their arguments tell how much is drawn.
 */

// The number of vertices and of copies

export const GL_DRAWS = {
	drawArrays: [ 2 ], drawElements: [ 1 ], drawRangeElements: [ 3 ], drawArraysInstanced: [ 2, 3 ], drawElementsInstanced: [ 1, 4 ],
	drawArraysInstancedANGLE: [ 2, 3 ], drawElementsInstancedANGLE: [ 1, 4 ], drawArraysInstancedBaseInstanceWEBGL: [ 2, 3 ], drawElementsInstancedBaseVertexBaseInstanceWEBGL: [ 1, 4 ]
};

// The extensions these functions belong to, also those below

export const DRAWING_EXTENSIONS = [ 'ANGLE_instanced_arrays', 'WEBGL_multi_draw', 'WEBGL_draw_instanced_base_vertex_base_instance', 'WEBGL_multi_draw_instanced_base_vertex_base_instance' ];

// Many objects at once: the list of vertex counts, where it starts, the list of copies, where it starts, and the number of draws

export const GL_MULTI_DRAWS = {
	multiDrawArraysWEBGL: [ 3, 4, - 1, - 1, 5 ], multiDrawElementsWEBGL: [ 1, 2, - 1, - 1, 6 ], multiDrawArraysInstancedWEBGL: [ 3, 4, 5, 6, 7 ], multiDrawElementsInstancedWEBGL: [ 1, 2, 6, 7, 8 ],
	multiDrawArraysInstancedBaseInstanceWEBGL: [ 3, 4, 5, 6, 9 ], multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL: [ 1, 2, 6, 7, 12 ]
};
