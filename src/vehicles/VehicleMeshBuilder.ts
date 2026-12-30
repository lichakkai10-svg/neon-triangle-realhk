import * as THREE from 'three';
import type { VehicleSpec } from './VehicleCatalog';

export interface BuiltVehicleVisual {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  wheels: THREE.Object3D[];
  frontWheelPivots: THREE.Object3D[];
  headlightMats: THREE.MeshStandardMaterial[];
  taillightMats: THREE.MeshStandardMaterial[];
  sirenLeft?: THREE.MeshStandardMaterial;
  sirenRight?: THREE.MeshStandardMaterial;
  headlightCone?: THREE.Mesh;
  underglowMat?: THREE.MeshBasicMaterial;
  paintMaterials: THREE.MeshPhysicalMaterial[];
}

/**
 * Helper: extrudes a 2D side-profile (z = forward, y = up) across vehicle width X
 * with smooth chamfers/bevels so vehicles have true aerodynamic curves instead of boxes.
 */
function buildSculptedProfile(
  pts: Array<[number, number]>,
  width: number,
  bevel = 0.08
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    shape.lineTo(pts[i][0], pts[i][1]);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.2, width - bevel * 2),
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel * 0.8,
    bevelSegments: 3,
  });
  // Map shape (X->Z forward, Y->Y up, extrude Z->X width centered at 0)
  geo.translate(0, 0, -(width - bevel * 2) / 2);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Self-crafted, aerodynamic multi-part 1:1 PBR vehicle builder:
 * - Sculpted beveled side profiles (fastback Nightwolf R34, sloped taxis, vans, double-deckers, deep-V Dai-Fei boat)
 * - Iconic R34 quad glowing circular taillights, front intercooler grille, side mirrors, GT wing
 * - Multi-spoke alloy rims with crimson brake calipers & clearcoat metallic car paint
 */
export function buildVehicleMesh(spec: VehicleSpec, colorOverride?: string): BuiltVehicleVisual {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const primaryHex = colorOverride ?? spec.primaryColor;
  const paintMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(primaryHex),
    metalness: spec.type === 'swat_armored' ? 0.35 : 0.78,
    roughness: spec.type === 'swat_armored' ? 0.52 : 0.14,
    clearcoat: spec.type === 'swat_armored' ? 0.15 : 1.0,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.85,
  });
  const secondaryMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(spec.secondaryColor),
    metalness: 0.65,
    roughness: 0.22,
    clearcoat: 0.85,
  });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: '#0a1420',
    metalness: 0.25,
    roughness: 0.05,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    transparent: true,
    opacity: 0.88,
    envMapIntensity: 2.2,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: '#dce4ef',
    metalness: 0.96,
    roughness: 0.12,
  });
  const carbonMat = new THREE.MeshStandardMaterial({
    color: '#15181e',
    metalness: 0.45,
    roughness: 0.42,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: '#131519',
    roughness: 0.86,
    metalness: 0.06,
  });
  const caliperMat = new THREE.MeshStandardMaterial({
    color: '#e52432',
    metalness: 0.6,
    roughness: 0.3,
  });
  const headlightMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    emissive: '#e6f5ff',
    emissiveIntensity: 3.6, // Triggers crisp HDR Bloom!
    roughness: 0.1,
  });
  const taillightMat = new THREE.MeshStandardMaterial({
    color: '#ff2838',
    emissive: '#ff162a',
    emissiveIntensity: 3.4, // Glowing crimson bloom!
    roughness: 0.12,
  });

  const wheels: THREE.Object3D[] = [];
  const frontWheelPivots: THREE.Object3D[] = [];
  let sirenLeft: THREE.MeshStandardMaterial | undefined;
  let sirenRight: THREE.MeshStandardMaterial | undefined;
  let headlightCone: THREE.Mesh | undefined;
  let underglowMat: THREE.MeshBasicMaterial | undefined;

  const L = spec.length;
  const W = spec.width;
  const H = spec.height;
  const halfL = L / 2;

  if (spec.category === 'boat') {
    // Deep-V tapered smuggling speedboat ("雙馬達大飛") with sleek flared bow & triple racing outboards
    const hullPts: Array<[number, number]> = [
      [-halfL, 0.22],
      [halfL * 0.62, 0.18],
      [halfL * 1.06, 0.78],
      [halfL * 0.82, 0.96],
      [-halfL, 0.88],
    ];
    const hull = new THREE.Mesh(buildSculptedProfile(hullPts, W, 0.12), paintMat);
    hull.castShadow = true;
    bodyGroup.add(hull);

    // Recessed deck + aerodynamic helm console + raked smoked windscreen
    const helm = new THREE.Mesh(new THREE.BoxGeometry(W * 0.48, 0.78, 1.45), carbonMat);
    helm.position.set(0, 1.12, 0.15);
    bodyGroup.add(helm);

    const windScreen = new THREE.Mesh(new THREE.BoxGeometry(W * 0.5, 0.58, 0.08), glassMat);
    windScreen.position.set(0, 1.56, 0.68);
    windScreen.rotation.x = -0.45;
    bodyGroup.add(windScreen);

    // Triple racing outboard motors
    for (const ox of [-0.62, 0, 0.62]) {
      const cowling = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.55, 6, 12), carbonMat);
      cowling.position.set(ox, 0.72, -halfL - 0.18);
      bodyGroup.add(cowling);
      const trim = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.14, 0.2, 10), chromeMat);
      trim.position.set(ox, 1.05, -halfL - 0.18);
      bodyGroup.add(trim);
    }

    const bowLight = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.22, 10), headlightMat);
    bowLight.rotation.x = Math.PI / 2;
    bowLight.position.set(0, 0.92, halfL * 0.96);
    bodyGroup.add(bowLight);

    const sternLight = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.1, 0.1), taillightMat);
    sternLight.position.set(0, 0.96, -halfL + 0.04);
    bodyGroup.add(sternLight);
  } else if (spec.type === 'cygnus_scooter') {
    // Sleek Taiwan modified street scooter with curved front fairing & chrome exhaust
    const bodyPts: Array<[number, number]> = [
      [-0.88, 0.34],
      [0.42, 0.32],
      [0.92, 0.65],
      [0.82, 1.08],
      [0.52, 1.06],
      [0.36, 0.56],
      [-0.08, 0.58],
      [-0.22, 0.84],
      [-0.86, 0.88],
    ];
    const fairing = new THREE.Mesh(buildSculptedProfile(bodyPts, 0.54, 0.05), paintMat);
    fairing.castShadow = true;
    bodyGroup.add(fairing);

    const seat = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.56, 6, 10), carbonMat);
    seat.rotation.x = Math.PI / 2;
    seat.position.set(0, 0.88, -0.45);
    bodyGroup.add(seat);

    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.78, 10), chromeMat);
    bar.rotation.z = Math.PI / 2;
    bar.position.set(0, 1.1, 0.62);
    bodyGroup.add(bar);

    const muffler = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.65, 10), chromeMat);
    muffler.rotation.x = Math.PI / 2 - 0.18;
    muffler.position.set(0.32, 0.42, -0.58);
    bodyGroup.add(muffler);

    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 0.08), headlightMat);
    hl.position.set(0, 0.88, 0.9);
    bodyGroup.add(hl);

    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.12, 0.08), taillightMat);
    tl.position.set(0, 0.84, -0.9);
    bodyGroup.add(tl);

    for (const [zPos, isFront] of [
      [0.68, true],
      [-0.66, false],
    ] as const) {
      const pivot = new THREE.Group();
      pivot.position.set(0, 0.3, zPos);
      const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.08, 10, 20), tireMat);
      wheel.rotation.y = Math.PI / 2;
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.12, 12), chromeMat);
      rim.rotation.z = Math.PI / 2;
      const wg = new THREE.Group();
      wg.add(wheel, rim);
      pivot.add(wg);
      root.add(pivot);
      wheels.push(wg);
      if (isFront) frontWheelPivots.push(pivot);
    }
  } else {
    const isTallBus = spec.type === 'double_decker' || spec.type === 'macau_shuttle';
    const isVan =
      spec.type === 'red_beast_minibus' ||
      spec.type === 'black_box_mpv' ||
      spec.type === 'cargo_van' ||
      spec.type === 'swat_armored';
    const isSports = spec.type === 'nightwolf_r34';

    const wheelRadius = isTallBus ? 0.5 : isVan ? 0.4 : 0.36;

    // 1. Sculpted aerodynamic beveled silhouette per vehicle class
    let profilePts: Array<[number, number]>;
    if (isSports) {
      // Widebody R34 GT coupe profile: low splitter, aggressive bonnet, raked windshield, fastback tail
      profilePts = [
        [-halfL, 0.34],
        [halfL, 0.26],
        [halfL * 1.03, 0.58],
        [halfL * 0.88, 0.78],
        [halfL * 0.36, 0.86],
        [halfL * 0.06, H],
        [-halfL * 0.44, H * 0.98],
        [-halfL * 0.76, 0.86],
        [-halfL * 1.02, 0.82],
        [-halfL * 1.03, 0.44],
      ];
    } else if (isTallBus) {
      // Modern curved-front HK double-decker / Cotai coach
      profilePts = [
        [-halfL, 0.45],
        [halfL, 0.42],
        [halfL * 1.02, H * 0.78],
        [halfL * 0.95, H],
        [-halfL * 0.97, H],
        [-halfL, H * 0.86],
      ];
    } else if (isVan) {
      // Executive MPV / Minibus sloped nose
      profilePts = [
        [-halfL, 0.36],
        [halfL, 0.34],
        [halfL * 1.02, 0.88],
        [halfL * 0.76, 1.08],
        [halfL * 0.46, H],
        [-halfL * 0.92, H],
        [-halfL, H * 0.82],
      ];
    } else {
      // Classic HK Red Crown Taxi / Police Cruiser 3-box sculpted sedan
      profilePts = [
        [-halfL, 0.34],
        [halfL, 0.32],
        [halfL * 1.02, 0.72],
        [halfL * 0.88, 0.84],
        [halfL * 0.38, 0.88],
        [halfL * 0.14, H],
        [-halfL * 0.46, H],
        [-halfL * 0.72, 0.88],
        [-halfL * 1.01, 0.84],
      ];
    }

    const bodyGeo = buildSculptedProfile(profilePts, W, isTallBus ? 0.12 : 0.09);
    const bodyMesh = new THREE.Mesh(bodyGeo, paintMat);
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    bodyGroup.add(bodyMesh);

    // Silver roof cap for HK Red Crown Taxi, or crimson stripe for Red Beast Minibus
    if (spec.type === 'red_crown_taxi') {
      const roof = new THREE.Mesh(new THREE.BoxGeometry(W * 0.88, 0.12, L * 0.42), secondaryMat);
      roof.position.set(0, H + 0.01, -L * 0.07);
      bodyGroup.add(roof);
      const lantern = new THREE.Mesh(
        new THREE.BoxGeometry(0.68, 0.2, 0.26),
        new THREE.MeshStandardMaterial({ color: '#fff8d4', emissive: '#ffdf6b', emissiveIntensity: 2.8 })
      );
      lantern.position.set(0, H + 0.16, 0.12);
      bodyGroup.add(lantern);
    } else if (spec.type === 'red_beast_minibus') {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(W * 0.96, 0.24, L * 0.84), secondaryMat);
      stripe.position.set(0, H + 0.04, -0.15);
      bodyGroup.add(stripe);
      const plaque = new THREE.Mesh(
        new THREE.BoxGeometry(1.18, 0.26, 0.08),
        new THREE.MeshStandardMaterial({ color: '#173624', emissive: '#3ef589', emissiveIntensity: 2.6 })
      );
      plaque.position.set(0, H - 0.35, halfL * 0.68);
      bodyGroup.add(plaque);
    }

    // Wrap-around glossy tinted greenhouse glass band
    const glassZ = isTallBus ? 0 : isVan ? -L * 0.05 : -L * 0.08;
    const glassL = isTallBus ? L * 0.94 : isVan ? L * 0.72 : L * 0.5;
    const glassH = isTallBus ? H * 0.34 : isVan ? H * 0.34 : H * 0.32;
    const glassY = isTallBus ? H * 0.74 : H * 0.75;
    const glassBand = new THREE.Mesh(
      new THREE.BoxGeometry(W * 0.96, glassH, glassL),
      glassMat
    );
    glassBand.position.set(0, glassY, glassZ);
    bodyGroup.add(glassBand);

    if (isTallBus) {
      const lowerGlass = new THREE.Mesh(new THREE.BoxGeometry(W * 0.98, H * 0.28, L * 0.88), glassMat);
      lowerGlass.position.set(0, H * 0.36, 0);
      bodyGroup.add(lowerGlass);
    }

    // Side wing mirrors (adds instant 3D realism!)
    for (const mx of [-W * 0.54, W * 0.54]) {
      const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.11, 0.12), carbonMat);
      mirror.position.set(mx, H * 0.68, halfL * 0.26);
      bodyGroup.add(mirror);
    }

    // Front bumper air dam + metallic intercooler grille
    const airDam = new THREE.Mesh(new THREE.BoxGeometry(W * 0.72, 0.26, 0.12), carbonMat);
    airDam.position.set(0, 0.44, halfL + 0.01);
    bodyGroup.add(airDam);
    const intercooler = new THREE.Mesh(new THREE.BoxGeometry(W * 0.52, 0.18, 0.14), chromeMat);
    intercooler.position.set(0, 0.43, halfL + 0.02);
    bodyGroup.add(intercooler);

    // Nightwolf R34 Signature Details: Carbon GT Wing, Quad Circular Blooming Crimson Taillights, Twin Exhausts, Underglow & Headlight Cones
    if (isSports) {
      // Sculpted Carbon GT Wing
      const wing = new THREE.Mesh(new THREE.BoxGeometry(W * 1.02, 0.06, 0.36), carbonMat);
      wing.position.set(0, 1.24, -halfL + 0.22);
      bodyGroup.add(wing);
      for (const sx of [-0.62, 0.62]) {
        const strut = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.4, 0.24), carbonMat);
        strut.position.set(sx, 1.02, -halfL + 0.24);
        bodyGroup.add(strut);
      }

      // Iconic R34 Quad Circular Glowing Crimson Taillights!
      const rearPanel = new THREE.Mesh(new THREE.BoxGeometry(W * 0.88, 0.28, 0.08), carbonMat);
      rearPanel.position.set(0, 0.68, -halfL - 0.01);
      bodyGroup.add(rearPanel);
      for (const tx of [-0.64, -0.4, 0.4, 0.64]) {
        const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.06, 16), taillightMat);
        ring.rotation.x = Math.PI / 2;
        ring.position.set(tx, 0.68, -halfL - 0.03);
        bodyGroup.add(ring);
      }

      // Twin chrome titanium exhaust pipes
      for (const ex of [-0.52, -0.34]) {
        const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.24, 12), chromeMat);
        pipe.rotation.x = Math.PI / 2;
        pipe.position.set(ex, 0.34, -halfL - 0.06);
        bodyGroup.add(pipe);
      }

      // Feathered radial cyan underglow + ground-projected headlight beam pool (no hard rectangle or floating grey cone!)
      const createRadialLightTex = (inner: string, mid: string) => {
        if (typeof document === 'undefined') return null;
        const c = document.createElement('canvas');
        c.width = 128;
        c.height = 128;
        const ctx = c.getContext('2d');
        if (ctx) {
          const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
          g.addColorStop(0, inner);
          g.addColorStop(0.5, mid);
          g.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, 128, 128);
        }
        const tex = new THREE.CanvasTexture(c);
        tex.colorSpace = THREE.SRGBColorSpace;
        return tex;
      };

      underglowMat = new THREE.MeshBasicMaterial({
        map: createRadialLightTex('rgba(25, 210, 245, 0.34)', 'rgba(25, 210, 245, 0.08)'),
        transparent: true,
        opacity: 0.36,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const glowPlane = new THREE.Mesh(new THREE.PlaneGeometry(W * 1.15, L * 1.02), underglowMat);
      glowPlane.rotation.x = -Math.PI / 2;
      glowPlane.position.set(0, 0.07, 0);
      glowPlane.userData.keepWithGLB = true;
      bodyGroup.add(glowPlane);

      const beamMat = new THREE.MeshBasicMaterial({
        map: createRadialLightTex('rgba(240, 248, 255, 0.32)', 'rgba(210, 232, 255, 0.08)'),
        transparent: true,
        opacity: 0.38,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      headlightCone = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 11.5), beamMat);
      headlightCone.rotation.x = -Math.PI / 2;
      headlightCone.position.set(0, 0.11, halfL + 5.6);
      headlightCone.userData.keepWithGLB = true;
      bodyGroup.add(headlightCone);

      const tailReflectMat = new THREE.MeshBasicMaterial({
        map: createRadialLightTex('rgba(255, 36, 68, 0.32)', 'rgba(255, 18, 52, 0.07)'),
        transparent: true,
        opacity: 0.34,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const tailReflect = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 3.2), tailReflectMat);
      tailReflect.rotation.x = -Math.PI / 2;
      tailReflect.position.set(0, 0.09, -halfL - 1.45);
      tailReflect.userData.keepWithGLB = true;
      bodyGroup.add(tailReflect);
    } else {
      // Standard sleek LED taillights
      for (const sx of [-W * 0.34, W * 0.34]) {
        const tl = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.16, 0.08), taillightMat);
        tl.position.set(sx, isTallBus ? 1.1 : 0.68, -halfL - 0.02);
        bodyGroup.add(tl);
      }
    }

    // Crisp LED Headlight Clusters
    for (const sx of [-W * 0.34, W * 0.34]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.16, 0.09), headlightMat);
      hl.position.set(sx, isTallBus ? 1.0 : 0.62, halfL + 0.02);
      bodyGroup.add(hl);
    }

    // Police & SWAT Flashing Red/Blue Lightbar
    if (spec.hasSiren) {
      sirenLeft = new THREE.MeshStandardMaterial({
        color: '#ff2838',
        emissive: '#ff1828',
        emissiveIntensity: 3.8,
      });
      sirenRight = new THREE.MeshStandardMaterial({
        color: '#2088ff',
        emissive: '#1878ff',
        emissiveIntensity: 3.8,
      });
      const barBase = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.12, 0.28), carbonMat);
      barBase.position.set(0, H + 0.07, 0.05);
      bodyGroup.add(barBase);
      const lLed = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.15, 0.26), sirenLeft);
      lLed.position.set(-0.32, H + 0.11, 0.05);
      bodyGroup.add(lLed);
      const rLed = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.15, 0.26), sirenRight);
      rLed.position.set(0.32, H + 0.11, 0.05);
      bodyGroup.add(rLed);
    }

    // 4 High-Detail Rotating Wheels (rounded tire profile + deep alloy rim + crimson brake caliper!)
    const axleZ = L * 0.31;
    const trackX = W * 0.5 - 0.04;
    const wheelPositions: Array<[number, number, boolean]> = [
      [-trackX, axleZ, true],
      [trackX, axleZ, true],
      [-trackX, -axleZ, false],
      [trackX, -axleZ, false],
    ];
    const tireGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.28, 20);
    tireGeo.rotateZ(Math.PI / 2);
    const rimGeo = new THREE.CylinderGeometry(wheelRadius * 0.68, wheelRadius * 0.68, 0.3, 12);
    rimGeo.rotateZ(Math.PI / 2);
    const caliperGeo = new THREE.BoxGeometry(0.14, wheelRadius * 0.42, wheelRadius * 0.28);

    for (const [wx, wz, isFront] of wheelPositions) {
      const pivot = new THREE.Group();
      pivot.position.set(wx, wheelRadius, wz);
      const wheelGroup = new THREE.Group();
      wheelGroup.add(new THREE.Mesh(tireGeo, tireMat));
      wheelGroup.add(new THREE.Mesh(rimGeo, chromeMat));
      pivot.add(wheelGroup);
      // Static red brake caliper visible inside rim on sports cars only (saves 4 DC per traffic car)
      if (isSports) {
        const cal = new THREE.Mesh(caliperGeo, caliperMat);
        cal.position.set(wx > 0 ? 0.04 : -0.04, 0.04, -wheelRadius * 0.32);
        pivot.add(cal);
      }

      root.add(pivot);
      wheels.push(wheelGroup);
      if (isFront) frontWheelPivots.push(pivot);
    }
  }

  return {
    root,
    bodyGroup,
    wheels,
    frontWheelPivots,
    headlightMats: [headlightMat],
    taillightMats: [taillightMat],
    sirenLeft,
    sirenRight,
    headlightCone,
    underglowMat,
    paintMaterials: [paintMat],
  };
}
