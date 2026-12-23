export interface IncomingCall {
  id: string;
  callerZh: string;
  bodyZh: string;
  isSecretContract: boolean;
  rewardHKD?: number;
  missionId?: string;
}

const SCAM_CALLS: Array<{ callerZh: string; bodyZh: string }> = [
  { callerZh: '+852 3890 ****（自稱入境處）', bodyZh: '「你好，你有一份重要出入境文件未領取，請按 9 字接聽廣東話專員……」' },
  { callerZh: '+852 2110 ****（速批財務）', bodyZh: '「陳生你好呀，睇你有冇興趣借番廿萬周轉？免入息免露面！」' },
  { callerZh: '+852 5492 ****（順路速遞）', bodyZh: '「你個包裹喺海關被扣留咗，請即刻轉帳解凍費……」' },
  { callerZh: '+853 6281 ****（賭廳推廣）', bodyZh: '「老細今晚過唔過大海？送你兩晚路氹套房加泥碼！」' },
];

/**
 * Darknet App "三角網" + random street phone calls (90% authentic HK/MO scam spam,
 * 10% secret high-reward darknet courier/hit contracts).
 */
export class PhoneSystem {
  private activeCall: IncomingCall | null = null;
  private cooldownSec = 38;
  private seq = 1;

  getActiveCall(): IncomingCall | null {
    return this.activeCall;
  }

  static generateCall(seq: number, rng: () => number = Math.random): IncomingCall {
    if (rng() < 0.1) {
      return {
        id: `call_${seq}`,
        callerZh: '【三角網・加密密單】未知號碼',
        bodyZh: '「新界屯門至旺角急單黑貨，接唔接？搞掂即袋 HK$2,800！」',
        isSecretContract: true,
        rewardHKD: 2800,
        missionId: 'nt_grey_cargo',
      };
    }
    const pick = SCAM_CALLS[Math.floor(rng() * SCAM_CALLS.length)];
    return {
      id: `call_${seq}`,
      callerZh: pick.callerZh,
      bodyZh: pick.bodyZh,
      isSecretContract: false,
    };
  }

  update(dt: number, inMission: boolean): IncomingCall | null {
    if (inMission || this.activeCall) return null;
    this.cooldownSec -= dt;
    if (this.cooldownSec <= 0) {
      this.cooldownSec = 55 + Math.random() * 45;
      this.activeCall = PhoneSystem.generateCall(this.seq++);
      return this.activeCall;
    }
    return null;
  }

  resolveCall(accept: boolean): { acceptedContract: boolean; call: IncomingCall | null } {
    const call = this.activeCall;
    this.activeCall = null;
    if (!call) return { acceptedContract: false, call: null };
    return { acceptedContract: accept && call.isSecretContract, call };
  }
}
