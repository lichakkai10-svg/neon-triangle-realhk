import type { CurrencyCode, WalletState } from '../core/types';
import { BASE_EXCHANGE_RATES, ECONOMY_COSTS } from '../core/GameConfig';

export interface BaccaratOutcome {
  playerCards: number[];
  bankerCards: number[];
  playerTotal: number;
  bankerTotal: number;
  winner: 'player' | 'banker' | 'tie';
  netDelta: number;
}

export interface MoneyChangerResult {
  ok: boolean;
  receivedAmount: number;
  stungByPolice: boolean;
  scammed: boolean;
  messageZh: string;
}

export interface IllicitFuelResult {
  ok: boolean;
  fireCustomsRaid: boolean;
  messageZh: string;
}

export interface BorderCrossResult {
  allowed: boolean;
  alarmStars: number;
  confiscatedDirtyCash: number;
  messageZh: string;
}

/**
 * Multi-currency underground economy (HKD / MOP / TWD), real-rules Baccarat,
 * Cotai Money Changers, NT Illicit Fuel, and 4 border-crossing rules.
 */
export class EconomySystem {
  readonly wallet: WalletState;
  private rates: Record<CurrencyCode, number> = { ...BASE_EXCHANGE_RATES };

  constructor(wallet: WalletState) {
    this.wallet = wallet;
  }

  getRates(): Record<CurrencyCode, number> {
    return { ...this.rates };
  }

  fluctuateRates(rng: () => number = Math.random): void {
    this.rates.MOP = Number((BASE_EXCHANGE_RATES.MOP * (0.96 + rng() * 0.09)).toFixed(3));
    this.rates.TWD = Number((BASE_EXCHANGE_RATES.TWD * (0.94 + rng() * 0.13)).toFixed(3));
  }

  addFunds(currency: CurrencyCode, amount: number): void {
    this.wallet[currency] = Math.max(0, Math.round(this.wallet[currency] + amount));
  }

  spendFunds(currency: CurrencyCode, amount: number): boolean {
    if (this.wallet[currency] < amount) return false;
    this.wallet[currency] = Math.round(this.wallet[currency] - amount);
    return true;
  }

  /**
   * Official bank exchange (blocked if ICAC froze accounts at >= 4 stars).
   */
  exchangeOfficial(from: CurrencyCode, to: CurrencyCode, amount: number): boolean {
    if (this.wallet.bankFrozen) return false;
    if (from === to || amount <= 0 || this.wallet[from] < amount) return false;
    const hkdBase = amount / this.rates[from];
    const converted = Math.floor(hkdBase * this.rates[to] * 0.97); // 3% bank spread
    this.wallet[from] -= amount;
    this.wallet[to] += converted;
    return true;
  }

  /**
   * Cotai outdoor Money Changer ("換錢黨"): +15% better black-market rate,
   * but 30% chance of undercover PJ police sting (+2 stars) or mugging.
   */
  exchangeMoneyChanger(
    from: CurrencyCode,
    to: CurrencyCode,
    amount: number,
    rng: () => number = Math.random
  ): MoneyChangerResult {
    if (amount <= 0 || this.wallet[from] < amount) {
      return { ok: false, receivedAmount: 0, stungByPolice: false, scammed: false, messageZh: '現金不足，換錢黨轉身行開。' };
    }

    const roll = rng();
    if (roll < 0.18) {
      // Undercover PJ police sting!
      return {
        ok: false,
        receivedAmount: 0,
        stungByPolice: true,
        scammed: false,
        messageZh: '「咪郁！司警放蛇！」暗盤交易中伏，即刻通緝！',
      };
    }
    if (roll < 0.30) {
      // Black-on-black scam!
      const lost = Math.floor(amount * 0.5);
      this.wallet[from] -= lost;
      return {
        ok: false,
        receivedAmount: 0,
        stungByPolice: false,
        scammed: true,
        messageZh: `遇上黑吃黑假鈔黨！損失 ${from} ${lost}。`,
      };
    }

    const hkdBase = amount / this.rates[from];
    const received = Math.floor(hkdBase * this.rates[to] * 1.15);
    this.wallet[from] -= amount;
    this.wallet[to] += received;
    return {
      ok: true,
      receivedAmount: received,
      stungByPolice: false,
      scammed: false,
      messageZh: `暗盤兌換成功！以 ${from} ${amount} 換得 ${to} ${received}。`,
    };
  }

  /**
   * NT Illicit Fuel Depot: HK$45 fills tank + instant 100% NOS,
   * with 40% risk of Fire Services / Customs raid!
   */
  buyIllicitFuel(rng: () => number = Math.random): IllicitFuelResult {
    if (!this.spendFunds('HKD', ECONOMY_COSTS.ILLICIT_FUEL_HKD)) {
      return { ok: false, fireCustomsRaid: false, messageZh: '港幣不足 HK$45，無法入私油。' };
    }
    const raid = rng() < 0.4;
    return {
      ok: true,
      fireCustomsRaid: raid,
      messageZh: raid
        ? '已入滿私油兼秒滿 NOS——但消防處特遣隊與海關突擊掃場！'
        : '新界私油站入滿油兼秒滿 NOS，僅收 HK$45！',
    };
  }

  /**
   * Genuine Punto Banco Baccarat drawing rules (0-9 modulo 10).
   */
  playBaccarat(
    betOn: 'player' | 'banker',
    stake: number,
    currency: CurrencyCode,
    rng: () => number = Math.random
  ): BaccaratOutcome | null {
    if (stake <= 0 || this.wallet[currency] < stake) return null;
    this.wallet[currency] -= stake;

    const draw = () => {
      const card = Math.floor(rng() * 13) + 1;
      return card >= 10 ? 0 : card;
    };

    const pCards = [draw(), draw()];
    const bCards = [draw(), draw()];
    let pTot = (pCards[0] + pCards[1]) % 10;
    let bTot = (bCards[0] + bCards[1]) % 10;

    // Natural 8 or 9 stands immediately
    if (pTot < 8 && bTot < 8) {
      let pThird: number | null = null;
      if (pTot <= 5) {
        pThird = draw();
        pCards.push(pThird);
        pTot = (pTot + pThird) % 10;
      }

      // Authentic Banker 3rd-card tableau
      let bankerDraws = false;
      if (pThird === null) {
        bankerDraws = bTot <= 5;
      } else if (bTot <= 2) {
        bankerDraws = true;
      } else if (bTot === 3 && pThird !== 8) {
        bankerDraws = true;
      } else if (bTot === 4 && pThird >= 2 && pThird <= 7) {
        bankerDraws = true;
      } else if (bTot === 5 && pThird >= 4 && pThird <= 7) {
        bankerDraws = true;
      } else if (bTot === 6 && (pThird === 6 || pThird === 7)) {
        bankerDraws = true;
      }

      if (bankerDraws) {
        const b3 = draw();
        bCards.push(b3);
        bTot = (bTot + b3) % 10;
      }
    }

    const winner: BaccaratOutcome['winner'] =
      pTot > bTot ? 'player' : bTot > pTot ? 'banker' : 'tie';

    let netDelta = -stake;
    if (winner === 'tie') {
      this.wallet[currency] += stake; // Push
      netDelta = 0;
    } else if (winner === betOn) {
      const mult = betOn === 'banker' ? 1.95 : 2.0;
      const payout = Math.round(stake * mult);
      this.wallet[currency] += payout;
      netDelta = payout - stake;
      // Winning a table hand also launders up to stake worth of dirty cash!
      if (this.wallet.dirtyCashHKD > 0) {
        const clean = Math.min(this.wallet.dirtyCashHKD, stake);
        this.wallet.dirtyCashHKD -= clean;
        this.wallet.HKD += clean;
      }
    }

    return {
      playerCards: pCards,
      bankerCards: bCards,
      playerTotal: pTot,
      bankerTotal: bTot,
      winner,
      netDelta,
    };
  }

  /**
   * Evaluates airport official crossing vs fake passport vs illegal sneak.
   */
  evaluateAirportBorder(mode: 'legal' | 'fake_passport', hasFakePassport: boolean, wantedStars: number): BorderCrossResult {
    if (mode === 'fake_passport') {
      if (!hasFakePassport) {
        return {
          allowed: false,
          alarmStars: 4,
          confiscatedDirtyCash: 0,
          messageZh: '無假護照硬闖海關！人臉識別觸發 4 星機場特警（ASU）圍捕！',
        };
      }
      return {
        allowed: true,
        alarmStars: 0,
        confiscatedDirtyCash: 0,
        messageZh: '假護照成功瞞過人臉識別，登機飛往目的地！',
      };
    }

    // Legal channel
    if (wantedStars >= 2) {
      return {
        allowed: false,
        alarmStars: 4,
        confiscatedDirtyCash: 0,
        messageZh: '通緝名單中走正規通道！口岸人臉警報大響，4 星特警殺到！',
      };
    }
    const confiscated = this.wallet.dirtyCashHKD;
    this.wallet.dirtyCashHKD = 0;
    return {
      allowed: true,
      alarmStars: 0,
      confiscatedDirtyCash: confiscated,
      messageZh:
        confiscated > 0
          ? `合法過關成功，但海關沒收了未洗黑錢 HK$${confiscated}。`
          : '合法過關完成，順利登機！',
    };
  }

  /**
   * Touch-only Heartbeat QTE evaluation (strictly no Spacebar needed — tap when cursor in [0.38, 0.62]).
   */
  static evaluateHeartbeatTap(cursor01: number): boolean {
    return cursor01 >= 0.36 && cursor01 <= 0.64;
  }
}
