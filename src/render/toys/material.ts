import { Color, MeshDepthMaterial, MeshStandardMaterial, Vector4, type IUniform, type WebGLProgramParametersWithUniforms } from 'three';
import { WARM_GLSL } from '../sloth/model';
import { KIND_CODE } from './build';

/**
 * The toys' one material: the animals' plush standard material (vertex colours, warm bounce, fuzzy
 * rim, glossy eyes with catchlights in view space) taught every toy surface, painted faces and the
 * kinds' own motion in the vertex shader. Every kind has its own instance for its constants, but the
 * code and cache key are the same, so they all share one program; the shadow pass shares a second.
 *
 * Per instance: aToyA (lids, gaze x, gaze y, heat from fire), aToyB (the kind's own motion),
 * aToyC (tint, and one more for the kind), aToyD (mood, mouth open, blush, cross-eyes).
 */

export interface ToyLook {
  kind: keyof typeof KIND_CODE;
  /** Iris colour, sRGB hex. */
  iris?: string;
  /** Cosines from the gaze of the iris and pupil edges, catchlight strength, and the open upper lid's edge. */
  eye?: [number, number, number, number];
  /** Curve of a closed eye's lash line: positive arches (happy), negative sags (asleep). */
  lidCurve?: number;
  /** Lids take the instance tint (for tinted bodies). */
  eyeTint?: boolean;
  /** Mouth: height, half width, line thickness, depth when fully open (face units). */
  mouth?: [number, number, number, number];
  /** Cheeks: x, y, radius, resting strength. */
  cheek?: [number, number, number, number];
  cheekColour?: string;
  /** Brows: x, y, half length, strength. */
  brow?: [number, number, number, number];
  /** Painted eyes (the lantern): x, y, size, on. */
  paintEye?: [number, number, number, number];
  ink?: string;
  /** Fuzzy rim colour and strength. */
  rim?: string;
  rimStrength?: number;
  /** Two vectors of the kind's own shape constants for the vertex shader. */
  shapeA?: [number, number, number, number];
  shapeB?: [number, number, number, number];
}

const COMMON = /* glsl */`
  attribute vec4 aPat; attribute vec3 aFace;
  attribute vec4 aToyA; attribute vec4 aToyB; attribute vec4 aToyC; attribute vec4 aToyD;
  uniform float uKind; uniform vec4 uShapeA; uniform vec4 uShapeB;
  vec3 toyRot( vec3 v, vec3 k, float a ) {
    float c = cos( a ); float s = sin( a );
    return v * c + cross( k, v ) * s + k * dot( k, v ) * ( 1.0 - c );
  }
  // Everything that moves inside a toy. p and n are in the toy's own space.
  void toyDeform( inout vec3 p, inout vec3 n ) {
    float code = aPat.w;
    if ( uKind < 0.5 ) {
      // Drum: the skin dips under the blow and rings in circles.
      if ( code > 0.0 ) {
        float R = uShapeA.x;
        float r = length( p.xz ) / R;
        float ring = aToyB.y * sin( r * 9.0 - aToyB.z ) * code;
        p.y += ring - code * aToyB.x;
        n.xz -= p.xz * ( 2.0 * aToyB.x / ( R * R ) ) * n.y;
        n = normalize( n );
      }
    } else if ( uKind < 1.5 ) {
      // Bellflower: the stem bends progressively, the bell nods further, the clapper swings inside
      // it and the petals flare.
      vec3 T = uShapeA.xyz; vec3 A = uShapeB.xyz; float L = uShapeA.w;
      vec3 w = vec3( aToyB.y, 0.0, -aToyB.x );
      float ang = length( w );
      vec3 k = ang > 1e-5 ? w / ang : vec3( 1.0, 0.0, 0.0 );
      if ( code <= 1.0 ) {
        p = toyRot( p, k, ang * code );
        n = toyRot( n, k, ang * code );
      } else {
        if ( code > 2.5 ) {
          vec3 C = T + A * 0.06;
          vec3 q = toyRot( toyRot( p - C, vec3( 1.0, 0.0, 0.0 ), aToyB.z ), vec3( 0.0, 0.0, 1.0 ), aToyC.w );
          n = toyRot( toyRot( n, vec3( 1.0, 0.0, 0.0 ), aToyB.z ), vec3( 0.0, 0.0, 1.0 ), aToyC.w );
          p = C + q;
        } else {
          vec3 q = p - T;
          float along = dot( q, A ) / L;
          vec3 radial = q - A * dot( q, A );
          float f = aToyB.w * smoothstep( 0.4, 1.0, along );
          p += radial * f * 0.38 - A * f * 0.12 * length( radial );
        }
        vec3 q = toyRot( p - T, k, ang * 1.25 );
        n = toyRot( n, k, ang * 1.25 );
        p = toyRot( T, k, ang ) + q;
      }
    } else if ( uKind < 2.5 ) {
      // Jelly: a wave climbs it from the plate, shearing it along the blow and squashing as it goes.
      if ( code > 0.5 ) {
        float H = uShapeA.x;
        float h = clamp( p.y / H, 0.0, 1.2 );
        float amp = aToyB.x; float ph = aToyB.y; vec2 dir = aToyB.zw;
        float wave = sin( ph - h * 2.6 );
        float hp = pow( h, 1.3 );
        float shear = amp * 0.3 * H * wave * hp;
        float sq = amp * 0.22 * cos( ph - h * 2.0 + 0.6 ) * h;
        p.y *= 1.0 - sq;
        p.xz *= 1.0 + sq * 0.55;
        p.xz += dir * shear;
        float slope = amp * 0.3 * ( -2.6 * cos( ph - h * 2.6 ) * hp + 1.3 * wave * pow( max( h, 1e-3 ), 0.3 ) );
        n.xz -= dir * slope * n.y;
        n = normalize( n );
      }
    } else if ( uKind < 3.5 ) {
      // Melon: rigid; it rolls in its instance matrix.
    } else if ( uKind < 4.5 ) {
      // Lantern: the tassel swings behind its motion.
      if ( code > 0.0 ) p.xz += aToyB.xy * code;
    } else if ( uKind < 5.5 ) {
      // Popcorn: stubby wings flap about hinges along the cob; the cob swells before it bursts.
      if ( code > 0.5 ) {
        float side = code < 1.5 ? 1.0 : -1.0;
        vec3 hinge = vec3( uShapeA.x * side, uShapeA.y, uShapeA.z );
        float a = side * aToyB.x;
        n = toyRot( n, vec3( 0.0, 0.0, 1.0 ), a );
        p = hinge + toyRot( p - hinge, vec3( 0.0, 0.0, 1.0 ), a );
      } else {
        float s = aToyB.z * 0.14 * ( 1.0 - 0.3 * abs( p.z ) );
        p.xy *= 1.0 + s;
      }
    } else if ( uKind < 6.5 ) {
      // Cloud: the puffs swell when it is happy, carrying the eyes out with them, and the rainbow is
      // shown only between its tail and head along the arch, each end drawn to a soft point.
      if ( code > 2.5 ) {
        p.z += 0.08 * aToyB.z;
      } else if ( code > 1.5 ) {
        p += n * 0.08 * aToyB.z;
      } else if ( code > 0.5 ) {
        float u = aFace.y;
        float uc = clamp( u, aToyB.w, aToyB.x );
        float k = smoothstep( 0.0, 0.08, aToyB.x - u ) * smoothstep( 0.0, 0.08, u - aToyB.w );
        float a0 = 3.14159265 * ( 1.0 - u );
        float a1 = 3.14159265 * ( 1.0 - uc );
        vec3 q0 = vec3( cos( a0 ) * uShapeA.x, uShapeA.y + sin( a0 ) * uShapeA.z, mix( uShapeB.x, uShapeB.y, sin( a0 ) ) );
        vec3 q1 = vec3( cos( a1 ) * uShapeA.x, uShapeA.y + sin( a1 ) * uShapeA.z, mix( uShapeB.x, uShapeB.y, sin( a1 ) ) );
        p = q1 + ( p - q0 ) * k;
      }
    } else if ( uKind < 7.5 ) {
      // Puffer: wrinkles as it empties, lumps when fire swells it, spines that lie flat or bristle,
      // lips that flap, fins that flutter.
      float R = uShapeA.x;
      float defl = aToyB.x; float bulge = aToyB.z;
      vec3 d = normalize( p + vec3( 0.0, 0.0, 1e-4 ) );
      if ( code < 0.5 || code > 5.5 ) {
        float wr = sin( d.x * 19.0 + d.y * 7.0 ) * sin( d.y * 17.0 - d.z * 11.0 );
        p += d * R * ( defl * 0.06 * wr + bulge * 0.07 * ( 0.5 + 0.5 * sin( d.x * 5.0 + d.y * 3.0 ) ) );
      } else if ( code < 2.5 ) {
        vec3 base = d * R;
        p = base + ( p - base ) * ( 1.0 - 0.72 * defl + 0.55 * bulge );
      } else if ( code < 3.5 ) {
        vec3 c = uShapeB.xyz;
        vec3 q = p - c;
        q.xy *= 1.0 + aToyB.y * 0.28;
        q.z += aToyB.y * 0.07 * ( 1.0 + q.z * 4.0 );
        p = c + q;
      } else if ( code < 5.5 ) {
        float side = code < 4.5 ? 1.0 : -1.0;
        vec3 hinge = vec3( side * R * 0.9, -0.12, 0.05 );
        float a = side * aToyC.w;
        n = toyRot( n, vec3( 0.0, 1.0, 0.0 ), a );
        p = hinge + toyRot( p - hinge, vec3( 0.0, 1.0, 0.0 ), a );
      }
    } else {
      // Bits: popcorn and petals share a mesh; the shape not wanted collapses away.
      if ( abs( code - aToyB.x ) > 0.5 ) p = vec3( 0.0 );
    }
  }
`;

const FRAGMENT_PARS = /* glsl */`
  varying vec4 vPat; varying vec3 vFace; varying vec3 vRest; varying vec3 vLocalView;
  varying vec4 vToyA; varying vec4 vToyB; varying vec4 vToyC; varying vec4 vToyD;
  uniform float uKind; uniform float uTime; uniform vec4 uShapeA; uniform vec4 uShapeB;
  uniform vec3 uIris; uniform vec4 uEye; uniform float uLidCurve; uniform float uEyeTint;
  uniform vec4 uMouth; uniform vec4 uCheek; uniform vec3 uCheekColour; uniform vec4 uBrow; uniform vec4 uPaintEye;
  uniform vec3 uInk; uniform vec4 uRim;
  float toyRough = 0.85; vec3 toyEmit = vec3( 0.0 ); float toyRimK = 1.0; float toyH = 0.0;
  float toyEyeOpen = 0.0; float toyWarm = 1.0;
  float toyHash( vec3 p ) {
    p = fract( p * 0.3183099 + 0.1 );
    p *= 17.0;
    return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
  }
  float toyNoise( vec3 x ) {
    vec3 i = floor( x ); vec3 f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
    return mix( mix( mix( toyHash( i ), toyHash( i + vec3( 1, 0, 0 ) ), f.x ),
                     mix( toyHash( i + vec3( 0, 1, 0 ) ), toyHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
                mix( mix( toyHash( i + vec3( 0, 0, 1 ) ), toyHash( i + vec3( 1, 0, 1 ) ), f.x ),
                     mix( toyHash( i + vec3( 0, 1, 1 ) ), toyHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
  }
  float toyLine( float d, float w ) { return 1.0 - smoothstep( w * 0.55, w, d ); }
  // Painted features on face-plane coordinates: mouth (smiling, frowning or open), cheeks, brows,
  // and painted eyes for a face with no eyeballs.
  vec3 toyFace( vec3 col, vec2 f ) {
    float mood = vToyD.x; float open = vToyD.y; float blush = vToyD.z;
    if ( uCheek.z > 0.0 ) {
      for ( int i = 0; i < 2; i++ ) {
        float s = i == 0 ? -1.0 : 1.0;
        float d = length( ( f - vec2( s * uCheek.x, uCheek.y ) ) / vec2( uCheek.z, uCheek.z * 0.72 ) );
        col = mix( col, uCheekColour, ( 1.0 - smoothstep( 0.35, 1.0, d ) ) * clamp( uCheek.w + blush, 0.0, 0.85 ) );
      }
    }
    if ( uMouth.y > 0.0 ) {
      float w = uMouth.y;
      vec2 q = f - vec2( 0.0, uMouth.x );
      float x = clamp( q.x, -w, w );
      float u = x / w;
      float top = mood * 0.55 * w * ( u * u - 0.4 );
      float bottom = top - open * uMouth.w * ( 1.0 - u * u );
      float inside = step( abs( q.x ), w ) * smoothstep( bottom - 0.005, bottom + 0.012, q.y ) * ( 1.0 - smoothstep( top - 0.012, top + 0.005, q.y ) );
      float tongue = inside * ( 1.0 - smoothstep( mix( top, bottom, 0.62 ) - 0.01, mix( top, bottom, 0.62 ) + 0.01, q.y ) ) * ( 1.0 - smoothstep( 0.5, 0.72, abs( u ) ) );
      col = mix( col, vec3( 0.24, 0.05, 0.07 ), inside * smoothstep( 0.0, 0.05, open ) );
      col = mix( col, vec3( 0.95, 0.32, 0.38 ), tongue * smoothstep( 0.2, 0.5, open ) );
      float dTop = length( vec2( q.x - x, q.y - top ) );
      float dBottom = length( vec2( q.x - x, q.y - bottom ) );
      float ink = max( toyLine( dTop, uMouth.z ), toyLine( dBottom, uMouth.z ) * smoothstep( 0.02, 0.1, open ) );
      col = mix( col, uInk, ink );
    }
    if ( uBrow.w > 0.0 ) {
      // Cross, the brows draw down and together and pucker the skin between them.
      float grump = max( -mood, 0.0 );
      for ( int i = 0; i < 2; i++ ) {
        float s = i == 0 ? -1.0 : 1.0;
        float a = s * ( 0.5 * grump - 0.3 * max( mood, 0.0 ) );
        vec2 c = vec2( s * ( uBrow.x - 0.06 * grump ), uBrow.y + 0.07 * max( mood, 0.0 ) - 0.04 * grump );
        vec2 dir = vec2( cos( a ), sin( a ) );
        vec2 q = f - c;
        float t = clamp( dot( q, dir ), -uBrow.z, uBrow.z );
        col = mix( col, uInk, toyLine( length( q - dir * t ), 0.085 ) * uBrow.w );
        vec2 lean = normalize( vec2( -s * 0.35, 1.0 ) );
        vec2 k = f - vec2( s * 0.075, uBrow.y - 0.1 );
        float tk = clamp( dot( k, lean ), -0.075, 0.075 );
        col = mix( col, uInk, toyLine( length( k - lean * tk ), 0.05 ) * uBrow.w * smoothstep( 0.3, 0.8, grump ) * 0.8 );
      }
    }
    if ( uPaintEye.w > 0.0 ) {
      float e = clamp( ( 1.0 - vToyA.x ) * vToyB.w, 0.0, 1.0 );
      float size = uPaintEye.z;
      for ( int i = 0; i < 2; i++ ) {
        float s = i == 0 ? -1.0 : 1.0;
        vec2 q = f - vec2( s * uPaintEye.x, uPaintEye.y );
        // Asleep: a soft sagging line. Awake: a round dark eye with a catchlight.
        float arc = abs( length( q - vec2( 0.0, size * 1.1 ) ) - size * 1.1 );
        float sleep = toyLine( arc, 0.045 ) * step( q.y, size * 0.25 ) * ( 1.0 - smoothstep( 0.15, 0.3, e ) );
        float oval = 1.0 - smoothstep( 0.9, 1.0, length( q / vec2( size * 0.72, size * max( e, 0.05 ) ) ) );
        oval *= smoothstep( 0.12, 0.25, e );
        col = mix( col, uInk, max( sleep, oval ) );
        float glint = 1.0 - smoothstep( 0.6, 1.0, length( ( q - vec2( -0.25, 0.35 ) * size * e ) / ( size * 0.22 ) ) );
        col = mix( col, vec3( 1.0, 0.97, 0.9 ), glint * oval );
      }
    }
    return col;
  }
  vec3 toyPerturb( vec3 surfPos, vec3 surfNorm, vec2 dHdxy ) {
    vec3 sx = dFdx( surfPos ); vec3 sy = dFdy( surfPos );
    vec3 r1 = cross( sy, surfNorm ); vec3 r2 = cross( surfNorm, sx );
    float det = dot( sx, r1 );
    vec3 grad = sign( det ) * ( dHdxy.x * r1 + dHdxy.y * r2 );
    return normalize( abs( det ) * surfNorm - grad );
  }
`;

/** Every surface, after the vertex colour is read. */
const SURFACES = /* glsl */`
  {
    float surf = floor( vPat.x + 0.5 );
    vec3 col = diffuseColor.rgb;
    if ( surf != 1.0 ) col = mix( col, col * vToyC.rgb, vPat.y );
    toyRough = vPat.z;
    vec3 q = vRest;
    if ( surf == 1.0 ) {
      // Eye: sclera, iris and pupil looking where the toy looks, lids that close over it with a
      // lash line, and a dark line where the eyeball meets the body.
      vec3 l = normalize( vFace );
      float side = vPat.y;
      vec2 g = vToyA.yz + vec2( -side * vToyD.w * 0.5, 0.0 );
      vec3 P = normalize( vec3( g, 1.0 ) );
      float c = dot( l, P );
      float iris = smoothstep( uEye.x - 0.022, uEye.x + 0.022, c );
      float pupil = smoothstep( uEye.y - 0.016, uEye.y + 0.016, c );
      vec3 ic = uIris * mix( 0.6, 1.45, smoothstep( 0.25, -0.35, l.y - P.y ) );
      ic *= mix( 0.35, 1.0, smoothstep( uEye.x + 0.004, uEye.x + 0.09, c ) );
      ic *= 0.9 + 0.1 * sin( atan( l.y - P.y, l.x - P.x ) * 23.0 );
      vec3 eye = mix( vec3( 0.8, 0.76, 0.7 ), ic, iris );
      eye = mix( eye, vec3( 0.025, 0.02, 0.03 ), pupil );
      float lid = clamp( vToyA.x, 0.0, 1.0 );
      float curve = mix( 0.16, uLidCurve, lid );
      float edgeU = mix( uEye.w, -0.1, lid ) - curve * l.x * l.x;
      float edgeL = mix( -0.82, -0.12, lid * lid ) + 0.08 * l.x * l.x + 0.3 * clamp( vToyD.x - 0.6, 0.0, 0.4 );
      float upper = smoothstep( edgeU - 0.02, edgeU + 0.02, l.y );
      float lower = 1.0 - smoothstep( edgeL - 0.02, edgeL + 0.02, l.y );
      float cover = max( upper, lower );
      vec3 lidCol = mix( col, col * vToyC.rgb, uEyeTint );
      vec3 c2 = mix( eye, lidCol, cover );
      float lash = toyLine( abs( l.y - edgeU ), 0.07 ) * 0.92 + toyLine( abs( l.y - edgeL ), 0.05 ) * 0.5 * ( 1.0 - upper );
      c2 = mix( c2, uInk, clamp( lash, 0.0, 1.0 ) );
      float socket = 1.0 - smoothstep( 0.0, 0.16, -vPat.z );
      c2 = mix( c2, uInk * 0.8, socket * 0.85 );
      col = c2;
      toyEyeOpen = 1.0 - cover;
      toyRough = mix( 0.06, 0.8, cover );
      toyWarm = cover;
    } else if ( surf == 3.0 ) {
      // Jelly: fruit seen through it with parallax, deeper colour in the thick of it. The fruit sits low
      // and to the sides, so it never shows through the face from the front or from above.
      vec3 V = normalize( vLocalView );
      float best = 1e3; vec3 fruit = vec3( 0.0 );
      for ( int k = 0; k < 4; k++ ) {
        vec4 s = k == 0 ? vec4( 0.6, 0.3, 0.02, 0.22 ) : k == 1 ? vec4( -0.62, 0.28, 0.06, 0.2 ) : k == 2 ? vec4( 0.26, 0.26, -0.56, 0.19 ) : vec4( -0.74, 0.6, -0.36, 0.17 );
        vec3 fc = k == 0 ? vec3( 0.95, 0.12, 0.16 ) : k == 1 ? vec3( 1.0, 0.45, 0.04 ) : k == 2 ? vec3( 0.42, 0.12, 0.5 ) : vec3( 0.78, 0.02, 0.1 );
        vec3 o = q - s.xyz;
        float b = dot( o, V );
        float cc = dot( o, o ) - s.w * s.w;
        float disc = b * b - cc;
        if ( disc > 0.0 ) {
          float t = -b - sqrt( disc );
          if ( t > 0.0 && t < best ) {
            best = t;
            vec3 hit = o + V * t;
            float seeds = step( 0.82, toyHash( floor( hit * 30.0 ) ) ) * ( k == 0 ? 1.0 : 0.0 );
            fruit = mix( fc * ( 0.75 + 0.35 * dot( normalize( hit ), vec3( 0.0, 0.7, 0.3 ) ) ), vec3( 1.0, 0.9, 0.5 ), seeds );
          }
        }
      }
      // Deep in the middle, glowing at the edges where light scatters through it.
      float facing = abs( dot( normalize( vNormal ), normalize( vViewPosition ) ) );
      float edge = pow( 1.0 - facing, 1.4 );
      float see = best < 1e2 ? exp( -best * 1.1 ) * 0.95 : 0.0;
      vec3 deep = vToyC.rgb * mix( 0.5, 0.85, edge );
      col = mix( deep, fruit * mix( vec3( 1.0 ), vToyC.rgb, 0.4 ), see * ( 1.0 - edge ) );
      toyEmit += vToyC.rgb * ( 0.1 + 0.5 * edge ) + col * 0.12;
      toyRough = 0.12;
      toyRimK = 0.0;
      toyWarm = 0.25;
    } else if ( surf == 4.0 ) {
      // Melon rind: wavy dark stripes from the stalk, a pale patch underneath.
      vec3 m = q - vec3( 0.0, uShapeA.y, 0.0 );
      float th = atan( m.x, m.z );
      float wig = toyNoise( m * 4.0 ) * 1.6 + 0.5 * sin( m.y * 6.0 + th * 3.0 );
      float stripe = smoothstep( 0.15, 0.45, sin( th * 7.0 + wig ) );
      vec3 light = vec3( 0.3, 0.6, 0.12 );
      vec3 dark = vec3( 0.025, 0.16, 0.035 );
      col = mix( light, dark, stripe * 0.92 ) * ( 0.92 + 0.16 * toyNoise( m * 22.0 ) );
      col = mix( col, vec3( 0.86, 0.8, 0.36 ), smoothstep( -0.6, -0.92, m.y / uShapeA.x ) * 0.75 );
      toyRough = 0.42;
    } else if ( surf == 5.0 ) {
      // Paper lantern: ribs round it, soft creases, and a warm light inside it when lit.
      float lat = q.y / uShapeA.y;
      float rib = toyLine( abs( fract( lat * 3.5 + 0.5 ) - 0.5 ), 0.07 );
      float crease = 0.5 + 0.5 * sin( atan( q.x, q.z ) * 16.0 );
      col *= 0.92 + 0.08 * crease;
      col = mix( col, col * 0.55, rib * 0.7 );
      vec3 vn = normalize( vNormal );
      float facing = abs( dot( vn, normalize( vViewPosition ) ) );
      float light = vToyB.z;
      vec3 warm = mix( vec3( 1.0, 0.42, 0.12 ), vec3( 1.0, 0.84, 0.48 ), facing );
      // Brightest through the middle of the paper, warm at the edges; ink and ribs hold the light back.
      float ink = vFace.z > 0.02 ? 1.0 - smoothstep( 0.0, 0.2, length( toyFace( vec3( 1.0 ), vFace.xy ) - vec3( 1.0 ) ) ) : 1.0;
      // Light through coloured paper comes out deeper than the paper looks by day.
      vec3 through = mix( col * col * 1.5, warm, 0.22 );
      toyEmit += through * ( 0.3 + 0.6 * facing ) * ( 1.0 - 0.8 * rib ) * light * ink;
      // Lit from inside, the paper takes less of the daylight on its outside.
      col *= 1.0 - 0.35 * light;
      toyRough = 0.9;
    } else if ( surf == 6.0 ) {
      // Corn: rows of plump kernels that leave little pits as they pop.
      float th = atan( q.y, q.x );
      float cu = th * 13.0 / 6.28318;
      float cid = floor( cu );
      float cv = q.z / 0.125 + fract( cid * 0.5 ) * 0.5 * 2.0;
      vec2 cell = vec2( cid, floor( cv ) );
      vec2 fq = vec2( fract( cu ), fract( cv ) ) - 0.5;
      float d = length( max( abs( fq ) - vec2( 0.16, 0.2 ), 0.0 ) );
      float left = toyHash( vec3( cell, 3.0 ) ) < vToyB.y ? 1.0 : 0.0;
      float bump = 1.0 - smoothstep( 0.06, 0.3, d );
      vec3 kernel = mix( vec3( 0.62, 0.3, 0.02 ), vec3( 1.0, 0.78, 0.22 ), bump * ( 0.7 + 0.3 * toyHash( vec3( cell, 7.0 ) ) ) );
      vec3 pit = mix( vec3( 0.72, 0.58, 0.3 ), vec3( 0.93, 0.86, 0.62 ), smoothstep( 0.1, 0.35, d ) );
      col = mix( pit, kernel, left );
      toyH = mix( -0.35 * ( 1.0 - smoothstep( 0.05, 0.32, d ) ), bump, left ) * 0.02;
      toyRough = mix( 0.8, 0.35, left * bump );
    } else if ( surf == 7.0 ) {
      // Cloud: soft, a shade darker and bluer when grumpy, pink when it giggles.
      float fl = toyNoise( q * 7.0 ) * 0.6 + toyNoise( q * 19.0 ) * 0.4;
      col *= 0.95 + 0.08 * fl;
      col *= mix( vec3( 1.0 ), vec3( 0.8, 0.83, 0.93 ), clamp( -vToyD.x, 0.0, 1.0 ) * 0.6 );
      col = mix( col, col * vec3( 1.04, 0.7, 0.8 ), vToyB.y * 0.85 );
      // Light soaks into a cloud: its shade stays bright and blue, never grey.
      toyEmit += col * vec3( 0.26, 0.25, 0.3 );
      toyRough = 1.0;
      // Sunlit edges on top only, so the scallops underneath stay crisp.
      vec3 skyUp = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
      toyRimK = 1.5 * smoothstep( -0.35, 0.6, dot( normalize( vNormal ), skyUp ) );
    } else if ( surf == 8.0 ) {
      // Wood: long grain, and vine laced in a criss-cross round the top.
      float th = atan( q.x, q.z );
      float grain = toyNoise( vec3( th * 5.0, q.y * 1.6, 0.0 ) ) * 0.7 + toyNoise( vec3( th * 19.0, q.y * 0.8, 3.0 ) ) * 0.3;
      col *= mix( vec3( 0.84, 0.8, 0.78 ), vec3( 1.07, 1.03, 1.0 ), grain );
      col *= 0.95 + 0.05 * sin( th * 26.0 + grain * 5.0 + q.y * 1.5 );
      float lo = uShapeB.x; float hi = uShapeB.y;
      if ( q.y > lo && q.y < hi ) {
        float t = ( q.y - lo ) / ( hi - lo );
        float x = fract( th * 7.0 / 6.28318 );
        float d = min( abs( x - t * 0.5 ), abs( x - 1.0 + t * 0.5 ) );
        float vine = toyLine( d * 6.0, 0.28 );
        col = mix( col, mix( vec3( 0.12, 0.42, 0.12 ), vec3( 0.3, 0.66, 0.2 ), toyLine( d * 6.0, 0.14 ) ), vine );
      }
    } else if ( surf == 9.0 ) {
      // Drum skin: pale, taut, faintly mottled, darker at the edge where it is laced.
      float r = length( q.xz ) / uShapeA.x;
      col *= 0.93 + 0.1 * toyNoise( q * 14.0 );
      col *= mix( 1.0, 0.82, smoothstep( 0.78, 1.0, r ) );
      toyEmit += col * 0.06;
      toyRough = 0.7;
    } else if ( surf == 10.0 ) {
      // Petal: velvety, with faint veins down each lobe.
      vec3 A = uShapeB.xyz;
      if ( dot( A, A ) > 0.25 ) {
        vec3 r0 = q - uShapeA.xyz;
        vec3 b1 = normalize( cross( A, vec3( 1.0, 0.0, 0.0 ) ) );
        vec3 b2 = cross( A, b1 );
        float ph = atan( dot( r0, b2 ), dot( r0, b1 ) );
        float vein = toyLine( abs( sin( ph * 3.0 ) ), 0.12 ) * 0.25 + toyLine( abs( sin( ph * 6.0 + 1.57 ) ), 0.07 ) * 0.12;
        col *= 1.0 - vein;
      }
      toyRimK = 1.6;
      toyRough = 0.75;
    } else if ( surf == 11.0 ) {
      // Rainbow: six soft bands across the arch.
      float t = clamp( vFace.x, 0.0, 0.999 ) * 6.0;
      float i = floor( t );
      vec3 band = i < 1.0 ? vec3( 1.0, 0.22, 0.25 ) : i < 2.0 ? vec3( 1.0, 0.52, 0.1 ) : i < 3.0 ? vec3( 1.0, 0.86, 0.18 )
        : i < 4.0 ? vec3( 0.3, 0.8, 0.3 ) : i < 5.0 ? vec3( 0.2, 0.55, 1.0 ) : vec3( 0.55, 0.3, 0.92 );
      col = band * ( 0.92 + 0.08 * smoothstep( 0.0, 0.5, abs( fract( t ) - 0.5 ) ) );
      toyEmit += col * 0.35;
      toyRough = 0.6;
      toyRimK = 0.4;
    } else if ( surf == 13.0 ) {
      // Felt: soft speckle, darker spots on the back, creases as it empties.
      vec3 d = normalize( q + vec3( 0.0, 0.0, 1e-4 ) );
      col *= 0.9 + 0.14 * toyNoise( q * 60.0 );
      vec3 cellP = d * 4.2;
      float spot = 1.0 - smoothstep( 0.18, 0.28, length( fract( cellP ) - 0.5 ) );
      col = mix( col, col * 0.62, spot * smoothstep( 0.1, 0.5, d.y ) * 0.8 );
      float wr = sin( d.x * 19.0 + d.y * 7.0 ) * sin( d.y * 17.0 - d.z * 11.0 );
      col *= 1.0 - vToyB.x * 0.3 * smoothstep( 0.2, 1.0, -wr );
      toyRimK = 1.5;
    } else if ( surf == 15.0 ) {
      toyEmit += col * 0.18;
    }
    if ( surf != 1.0 && vFace.z > 0.02 ) col = toyFace( col, vFace.xy );
    diffuseColor.rgb = col;
  }
`;

const EMISSIVE = /* glsl */`
  {
    ${WARM_GLSL.replace('totalEmissiveRadiance +=', 'totalEmissiveRadiance += toyWarm *')}
    totalEmissiveRadiance += toyEmit;
    if ( toyEyeOpen > 0.0 ) {
      vec3 nv = normalize( normal );
      float c1 = smoothstep( 0.95, 0.965, dot( nv, normalize( vec3( -0.36, 0.48, 0.8 ) ) ) );
      float c2 = smoothstep( 0.992, 0.996, dot( nv, normalize( vec3( 0.32, -0.26, 0.91 ) ) ) );
      totalEmissiveRadiance += vec3( 1.0, 0.98, 0.94 ) * max( c1, c2 * 0.75 ) * 1.5 * uEye.z * toyEyeOpen;
      totalEmissiveRadiance += diffuseColor.rgb * 0.12 * toyEyeOpen;
    }
  }
`;

const RIM = /* glsl */`
  {
    vec3 rv = vViewPosition * inversesqrt( max( dot( vViewPosition, vViewPosition ), 1e-8 ) );
    float rimF = 1.0 - saturate( dot( normal, rv ) );
    vec3 sheen = mix( uRim.rgb, diffuseColor.rgb * 1.6 + 0.05, 0.45 );
    outgoingLight += sheen * pow( rimF, 2.4 ) * uRim.w * toyRimK * ( 1.0 - toyEyeOpen );
    // Fire leaves a warm glow on what it touched, brightest round the edges.
    outgoingLight += vec3( 1.0, 0.46, 0.14 ) * vToyA.w * ( 0.22 + 0.9 * pow( rimF, 1.6 ) );
  }
`;

const VERTEX_PARS = `${COMMON}
  uniform float uTime;
  varying vec4 vPat; varying vec3 vFace; varying vec3 vRest; varying vec3 vLocalView;
  varying vec4 vToyA; varying vec4 vToyB; varying vec4 vToyC; varying vec4 vToyD;`;

function colour(hex: string | undefined, fallback: string): Color {
  return new Color(hex ?? fallback);
}

function rimValue(look: ToyLook): Vector4 {
  const c = colour(look.rim, '#FFE6C8');
  return new Vector4(c.r, c.g, c.b, look.rimStrength ?? 0.35);
}

/** Shared by reference: one clock for every toy material. */
export const toyTime: IUniform<number> = { value: 0 };

export interface ToyMaterials {
  material: MeshStandardMaterial;
  depth: MeshDepthMaterial;
}

export function createToyMaterials(look: ToyLook): ToyMaterials {
  const e = look.eye ?? [0.82, 0.93, 1, 0.72];
  const uniforms: Record<string, IUniform> = {
    uKind: { value: KIND_CODE[look.kind] },
    uTime: toyTime,
    uShapeA: { value: new Vector4(...(look.shapeA ?? [1, 1, 1, 1])) },
    uShapeB: { value: new Vector4(...(look.shapeB ?? [0, 0, 0, 0])) },
    uIris: { value: colour(look.iris, '#5A3A22') },
    uEye: { value: new Vector4(...e) },
    uLidCurve: { value: look.lidCurve ?? 0.16 },
    uEyeTint: { value: look.eyeTint ? 1 : 0 },
    uMouth: { value: new Vector4(...(look.mouth ?? [0, 0, 0, 0])) },
    uCheek: { value: new Vector4(...(look.cheek ?? [0, 0, 0, 0])) },
    uCheekColour: { value: colour(look.cheekColour, '#FF8FA6') },
    uBrow: { value: new Vector4(...(look.brow ?? [0, 0, 0, 0])) },
    uPaintEye: { value: new Vector4(...(look.paintEye ?? [0, 0, 0, 0])) },
    uInk: { value: colour(look.ink, '#3A2226') },
    uRim: { value: rimValue(look) },
  };
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
  material.name = `toy-${look.kind}`;
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        vec3 toyP = position; vec3 toyN = objectNormal;
        toyDeform( toyP, toyN );
        objectNormal = toyN;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed = toyP;
        vPat = aPat; vFace = aFace; vRest = position;
        vToyA = aToyA; vToyB = aToyB; vToyC = aToyC; vToyD = aToyD;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vLocalView = vec3( 0.0, 0.0, -1.0 );
        if ( uKind > 1.5 && uKind < 2.5 ) {
          mat4 toyM = modelMatrix;
          #ifdef USE_INSTANCING
            toyM = modelMatrix * instanceMatrix;
          #endif
          vec3 camL = inverse( mat3( toyM ) ) * ( cameraPosition - toyM[ 3 ].xyz );
          vLocalView = toyP - camL;
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${SURFACES}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = toyRough;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        normal = toyPerturb( -vViewPosition, normal, vec2( dFdx( toyH ), dFdy( toyH ) ) );`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${EMISSIVE}`)
      .replace('#include <opaque_fragment>', `${RIM}\n#include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'toy';

  const depth = new MeshDepthMaterial();
  depth.name = `toy-${look.kind}-depth`;
  depth.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${COMMON}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        { vec3 toyN = normal; toyDeform( transformed, toyN ); }`);
  };
  depth.customProgramCacheKey = () => 'toyDepth';
  return { material, depth };
}

/** Linear colour as a plain triple, for instance tints. */
export function linearTriple(hex: string): [number, number, number] {
  const c = new Color(hex);
  return [c.r, c.g, c.b];
}
