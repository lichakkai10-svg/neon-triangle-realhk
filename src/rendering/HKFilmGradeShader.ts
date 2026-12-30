import * as THREE from 'three';

/**
 * Lightweight Hong Kong Neo-Noir Film Color Grading Shader for Three.js EffectComposer.
 * Applies cinema split-toning (cool indigo-teal shadows, warm sodium-amber highlights),
 * gentle filmic S-curve contrast, subtle neon saturation lift, soft vignette, and ultra-fine
 * 35mm night grain — tuned per weather/time so daytime stays crisp and natural.
 */
export const HKFilmGradeShader = {
  name: 'HKFilmGradeShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uGradeStrength: { value: 0.82 },
    uVignette: { value: 0.28 },
    uGrainAmount: { value: 0.012 },
    uTime: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uGradeStrength;
    uniform float uVignette;
    uniform float uGrainAmount;
    uniform float uTime;
    varying vec2 vUv;

    float filmHash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      vec3 col = max(texel.rgb, vec3(0.0));

      // Luminance in linear HDR space
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));

      // 1. Hong Kong Neo-Noir Split-Toning (teal-indigo shadows, warm amber-gold highlights)
      float shadowMask = 1.0 - smoothstep(0.02, 0.36, luma);
      float highMask = smoothstep(0.28, 0.95, luma);
      vec3 shadowTint = vec3(0.90, 1.02, 1.12);
      vec3 highTint = vec3(1.08, 1.00, 0.90);
      vec3 graded = col * mix(vec3(1.0), shadowTint, shadowMask * 0.58);
      graded *= mix(vec3(1.0), highTint, highMask * 0.42);

      // 2. Subtle filmic contrast punch (preserves shadow readability & HDR bloom highlights)
      graded = mix(graded, graded * graded * (3.0 - 2.0 * clamp(graded, 0.0, 1.0)), 0.16);

      // 3. Gentle cinematic saturation lift so neon signs & wet reflections pop like 35mm film
      float gLuma = dot(graded, vec3(0.2126, 0.7152, 0.0722));
      graded = mix(vec3(gLuma), graded, 1.12);

      vec3 finalCol = mix(col, max(graded, vec3(0.0)), uGradeStrength);

      // 4. Soft cinema lens vignette
      vec2 centered = vUv * 2.0 - 1.0;
      float vig = 1.0 - dot(centered, centered) * uVignette;
      finalCol *= clamp(vig, 0.62, 1.0);

      // 5. Ultra-fine animated 35mm film grain (strongest in dark midtones)
      float grain = (filmHash(vUv * 512.0 + fract(uTime * 1.7)) - 0.5) * uGrainAmount;
      finalCol += grain * (0.35 + 0.65 * shadowMask);

      gl_FragColor = vec4(max(finalCol, vec3(0.0)), texel.a);
    }
  `,
};

/**
 * Wet-Asphalt Planar Mirror Reflection Shader for Three.js Reflector (high preset, wet weather).
 * Masks real-time planar reflections by organic wet puddles, rain ripples, grazing Fresnel angle,
 * and smooth radial distance falloff so lane markings remain sharp while wet roads mirror neon & towers.
 */
export const HKWetRoadReflectorShader = {
  name: 'HKWetRoadReflectorShader',
  uniforms: {
    color: { value: new THREE.Color('#d8e6f8') },
    tDiffuse: { value: null as THREE.Texture | null },
    textureMatrix: { value: new THREE.Matrix4() },
    uPlayerPos: { value: new THREE.Vector3(242, 0, 29) },
    uTime: { value: 0.0 },
    uStrength: { value: 0.46 },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vWorldPos;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorldPos = wp.xyz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 color;
    uniform sampler2D tDiffuse;
    uniform vec3 uPlayerPos;
    uniform float uTime;
    uniform float uStrength;
    varying vec4 vUv;
    varying vec3 vWorldPos;

    float puddleNoise(vec2 p) {
      return sin(p.x * 0.24) * cos(p.y * 0.21) * 0.5
           + sin((p.x + p.y) * 0.13) * 0.3
           + cos((p.x * 0.41 - p.y * 0.37)) * 0.2;
    }

    void main() {
      float distXZ = length(vWorldPos.xz - uPlayerPos.xz);
      float distFade = 1.0 - smoothstep(36.0, 84.0, distXZ);
      if (distFade <= 0.005 || uStrength <= 0.005) discard;

      // Subtle rain-ripple distortion in projected planar mirror UVs
      float rippleX = sin(vWorldPos.x * 2.2 + uTime * 3.1) * 0.0022;
      float rippleY = cos(vWorldPos.z * 2.4 - uTime * 2.7) * 0.0022;
      vec4 projUv = vUv;
      projUv.x += rippleX * projUv.w;
      projUv.y += rippleY * projUv.w;

      vec3 refl = texture2DProj(tDiffuse, projUv).rgb * color;

      // Organic wet puddle coverage + damp sheen + grazing Schlick Fresnel
      float puddle = smoothstep(-0.22, 0.42, puddleNoise(vWorldPos.xz));
      vec3 viewDir = normalize(cameraPosition - vWorldPos);
      float ndv = clamp(viewDir.y, 0.0, 1.0);
      float fresnel = 0.24 + 0.76 * pow(1.0 - ndv, 2.2);

      // Keep bright specular reflections (neon signs, windows, car lights) vivid on dark wet asphalt
      float reflLuma = dot(refl, vec3(0.299, 0.587, 0.114));
      float highlightBoost = 0.75 + smoothstep(0.18, 0.85, reflLuma) * 0.55;
      float alpha = clamp((0.32 + puddle * 0.68) * fresnel * distFade * uStrength * highlightBoost, 0.0, 0.56);
      if (alpha <= 0.01) discard;

      gl_FragColor = vec4(refl, alpha);
    }
  `,
};
