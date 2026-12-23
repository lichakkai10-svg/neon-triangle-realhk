import { describe, expect, it } from 'vitest';
import { WantedSystem } from '../systems/WantedSystem';
import { EconomySystem } from '../systems/EconomySystem';
import { PhoneSystem } from '../systems/PhoneSystem';

describe('Wanted Heat Decay, CCTV/Dashcam, Economy & Border Rules', () => {
  it('maps 0-100 heat to exact 10/25/45/65/85 thresholds and decays cleanly back to 0', () => {
    expect(WantedSystem.computeStars(9)).toBe(0);
    expect(WantedSystem.computeStars(10)).toBe(1);
    expect(WantedSystem.computeStars(25)).toBe(2);
    expect(WantedSystem.computeStars(45)).toBe(3);
    expect(WantedSystem.computeStars(65)).toBe(4);
    expect(WantedSystem.computeStars(85)).toBe(5);

    const w = new WantedSystem();
    w.setMinimumStars(2);
    expect(w.getStars()).toBe(2);

    // Out of police sight for 12 seconds -> must decay all the way to 0 (historical bug fix)
    for (let i = 0; i < 24; i++) {
      w.update(0.5, 0, 0, true, [], 200, false);
    }
    expect(w.getHeat()).toBe(0);
    expect(w.getStars()).toBe(0);
  });

  it('locks unmasked faces under CCTV (1.8x heat), triggers Dashcam viral heat, and jammer pauses police', () => {
    const w = new WantedSystem();
    const res = w.addHeat(20, { wearingMask: false, isDaytimeDowntown: true, dashcamCrime: true });
    expect(res.triggeredViral).toBe(true);
    expect(w.getSnapshot().socialViralExposed).toBe(true);

    const cctv = [{ id: 'c1', x: 0, y: 7, z: 0, radius: 30 }];
    let locked = false;
    for (let i = 0; i < 6; i++) {
      const r = w.update(0.5, 5, 5, false, cctv, 10, false);
      if (r.cctvLockedNow) locked = true;
    }
    expect(locked).toBe(true);
    expect(w.getHeat()).toBeGreaterThan(30); // Multiplied by 1.8x

    // Apliu St signal jammer halts police reinforcements
    w.activateJammer();
    expect(w.getDesiredPoliceCount(1.0)).toBe(0);

    // Washroom disguise clears both heat & identity
    w.applyWashroomDisguise();
    expect(w.getHeat()).toBe(0);
    expect(w.getSnapshot().socialViralExposed).toBe(false);
    expect(w.getSnapshot().faceKnownByPolice).toBe(false);
  });

  it('runs real Punto Banco Baccarat, Cotai Money Changer risk, NT Illicit Fuel, and Border rules', () => {
    const econ = new EconomySystem({ HKD: 10000, MOP: 4000, TWD: 5000, dirtyCashHKD: 2000, bankFrozen: false });

    // Money changer sting vs success
    const sting = econ.exchangeMoneyChanger('HKD', 'MOP', 1000, () => 0.05);
    expect(sting.stungByPolice).toBe(true);

    const goodTrade = econ.exchangeMoneyChanger('HKD', 'MOP', 1000, () => 0.8);
    expect(goodTrade.ok).toBe(true);
    expect(goodTrade.receivedAmount).toBeGreaterThan(1100);

    // Illicit fuel raid roll
    const fuelRaid = econ.buyIllicitFuel(() => 0.2);
    expect(fuelRaid.ok).toBe(true);
    expect(fuelRaid.fireCustomsRaid).toBe(true);

    // Genuine Baccarat stays within 0..9
    const bac = econ.playBaccarat('banker', 1000, 'MOP', () => 0.45);
    expect(bac).not.toBeNull();
    expect(bac!.playerTotal).toBeGreaterThanOrEqual(0);
    expect(bac!.playerTotal).toBeLessThanOrEqual(9);
    expect(bac!.bankerTotal).toBeGreaterThanOrEqual(0);
    expect(bac!.bankerTotal).toBeLessThanOrEqual(9);

    // Border rules: sneaking fake passport without having one triggers 4 stars
    const sneakFail = econ.evaluateAirportBorder('fake_passport', false, 0);
    expect(sneakFail.allowed).toBe(false);
    expect(sneakFail.alarmStars).toBe(4);

    // Legal crossing confiscates dirty cash
    const legal = econ.evaluateAirportBorder('legal', false, 0);
    expect(legal.allowed).toBe(true);
    expect(legal.confiscatedDirtyCash).toBe(2000);
    expect(econ.wallet.dirtyCashHKD).toBe(0);

    // Touch Heartbeat QTE
    expect(EconomySystem.evaluateHeartbeatTap(0.5)).toBe(true);
    expect(EconomySystem.evaluateHeartbeatTap(0.1)).toBe(false);

    // PhoneSystem 90% scam / 10% secret contract
    expect(PhoneSystem.generateCall(1, () => 0.05).isSecretContract).toBe(true);
    expect(PhoneSystem.generateCall(2, () => 0.6).isSecretContract).toBe(false);
  });
});
