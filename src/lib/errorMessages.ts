import type { EngineError, EngineErrorCode } from '@/engine';

const CODE_MESSAGES: Record<EngineErrorCode, string> = {
  DATA_EMPTY: '数据为空或观测点不足（至少需要 2 个观测点）',
  DATA_INVALID: '存在非法的时间/浓度数值，或时间未按升序排列',
  DATA_MISSING_TIME_COLUMN: 'CSV 缺少 time 时间列',
  DATA_DUPLICATE_TIME: '存在重复的时间点',
  DATA_NEGATIVE_TIME: '存在负的时间值',
  DATA_NO_SPECIES: '未找到任何物种浓度列',
  DATA_NEGATIVE_CONCENTRATION: '存在负的浓度值（超出模型适用范围）',
  DATA_SPECIES_MISMATCH: '数据中的物种与所选模型不匹配',
  DATA_TIME_BEFORE_T0: '存在早于初始时间 t₀ 的观测点',
  INITIAL_STATE_INVALID: '初始状态非法：t₀ 与各物种初始浓度必须为有限非负数，且需显式确认',
  MODEL_UNKNOWN: '未知的模型 ID',
  PARAM_COUNT_MISMATCH: '参数个数与模型定义不一致',
  PARAM_OUT_OF_BOUNDS: '参数超出允许范围',
  SOLVER_INVALID_OPTIONS: '求解器选项非法',
  SOLVER_MAX_STEPS: '求解器达到最大步数上限，未能完成积分',
  SOLVER_DIVERGED: '求解器发散（步长过小或数值溢出）',
  FIT_BOUNDS_INVALID: '拟合边界非法（需 lower < upper 且均为有限值）',
  FIT_NO_VALID_OBSERVATIONS: '没有可用于拟合的有效观测点',
  FIT_NOT_CONVERGED: '拟合未收敛',
  FIT_SINGULAR_JACOBIAN: '雅可比矩阵奇异，参数不可辨识',
  NOT_IMPLEMENTED: '该功能尚未实现',
};

export function describeError(error: EngineError): string {
  const base = CODE_MESSAGES[error.code] ?? error.message;
  const parts: string[] = [];
  const rows = error.details?.rows;
  if (Array.isArray(rows) && rows.length > 0) {
    parts.push(`行号：${rows.join(', ')}`);
  }
  const species = error.details?.species;
  if (Array.isArray(species) && species.length > 0) {
    parts.push(`物种：${species.join(', ')}`);
  } else if (typeof species === 'string') {
    parts.push(`物种：${species}`);
  }
  return parts.length > 0 ? `${base}（${parts.join('；')}）` : base;
}