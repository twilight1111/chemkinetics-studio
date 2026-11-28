import type { EngineError, EngineErrorCode } from '@/engine';

const CODE_MESSAGES: Record<EngineErrorCode, string> = {
  DATA_EMPTY: '数据为空或观测点不足（至少需要 2 个观测点）',
  DATA_INVALID:
    'CSV 结构或数值非法（引号未闭合、行字段数与表头不一致、空表头列名、重复列名（含 time，大小写不敏感）、非法时间/浓度数值等）',
  DATA_MISSING_TIME_COLUMN: 'CSV 缺少 time 时间列',
  DATA_DUPLICATE_TIME: '存在重复的时间点',
  DATA_NEGATIVE_TIME: '存在负的时间值',
  DATA_NO_SPECIES: '未找到任何物种浓度列',
  DATA_NEGATIVE_CONCENTRATION: '存在负的浓度值（超出模型适用范围）',
  DATA_SPECIES_MISMATCH: '数据中的物种与所选模型不匹配',
  DATA_TIME_BEFORE_T0: '存在早于初始时间 t₀ 的观测点',
  DATA_UNIT_CONFLICT:
    'CSV 元数据声明的单位与当前选择的导入单位不一致，已阻止导入（未做任何换算）。请将单位选择改为与文件一致，或删除/修正文件中的 # time_unit / # concentration_unit 注释后重试',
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
  FIT_NOT_IDENTIFIABLE:
    '数据对自由参数无辨识能力（如 A₀=0、仅有初始时刻观测、某参数对预测无灵敏度或目标函数在界内平坦）：数值收敛不代表参数可估计，已拒绝拟合',
  FIT_CONFIG_INVALID: '拟合配置非法：评估预算 maxEvaluations 需为 ≥67 的整数，容差需为有限正数',
  FIT_WEIGHTS_INVALID:
    '观测权重配置非法：σ 须由用户声明且为有限正数（不得用残差估计），WLS 需覆盖全部观测物种，自定义权重须为有限正数且不重复',
  BOOTSTRAP_INPUT_MISMATCH:
    'Bootstrap 输入不一致：数据集与拟合结果不匹配（模型、时间点、观测值或缺失掩码已变化），请对当前数据集重新拟合后再执行 Bootstrap',
  PROFILE_INPUT_MISMATCH:
    'Profile Likelihood 输入不一致：数据集与拟合结果不匹配（模型、时间点、观测值、缺失掩码或权重已变化），请对当前数据集重新拟合后再执行分析',
  WORKER_INTERNAL_ERROR:
    '内部计算异常：计算过程中抛出未预期的内部错误（含数值稳定性保护触发），任务已终止且未产生结果；请重试，若反复出现请报告',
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
  const parameter = error.details?.parameter;
  if (typeof parameter === 'string') {
    // Only FIT_NOT_IDENTIFIABLE actually means "this parameter cannot be
    // estimated"; the other codes attach details.parameter for diagnosis.
    parts.push(
      error.code === 'FIT_NOT_IDENTIFIABLE'
        ? `不可辨识参数：${parameter}`
        : `参数：${parameter}`,
    );
  }
  if (error.code === 'DATA_UNIT_CONFLICT') {
    const d = error.details ?? {};
    parts.push(`文件声明：${d.fileTimeUnit ?? '无'} / ${d.fileConcentrationUnit ?? '无'}`);
    parts.push(`当前选择：${d.selectedTimeUnit} / ${d.selectedConcentrationUnit}`);
  }
  return parts.length > 0 ? `${base}（${parts.join('；')}）` : base;
}