// Only describe known, structured coverage gaps. Never render raw model or
// spreadsheet data as a claim that a workbook was completely read.
const labels = {
  XLSX_FORMULA_UNEVALUATED: '公式未计算，请核对原表。',
  XLSX_CELL_ERROR: '表格含错误值，未作为确定事实。',
  XLSX_CELL_UNSUPPORTED: '部分单元格格式未读取。',
  XLSX_HYPERLINK_TARGET_UNREAD: '超链接目标未读取或访问。',
  XLSX_COMMENTS_UNREAD: '批注未读取。',
  XLSX_IMAGES_UNREAD: '表格中的图片未读取。',
  XLSX_CHARTS_UNREAD: '表格中的图表未读取。',
  XLSX_EMBEDDED_OBJECTS_UNREAD: '表格中的嵌入对象未读取。',
  XLSX_EXTERNAL_LINKS_UNREAD: '外部链接未读取或访问。',
  XLSX_HIDDEN_SHEET: '隐藏工作表未纳入读取内容。',
  XLSX_HIDDEN_ROWS_PRESENT: '隐藏行未纳入读取内容。',
  XLSX_HIDDEN_COLUMNS_PRESENT: '隐藏列未纳入读取内容。',
  XLSX_MERGED_CELLS: '合并单元格仅保留原有值，未推断填充。',
  XLSX_CONDITIONAL_FORMATTING_UNREAD: '条件格式未分析。',
  XLSX_DATA_VALIDATION_UNREAD: '数据验证规则未分析。',
  XLSX_PRINT_LAYOUT_UNREAD: '打印布局未分析。',
  XLSX_NUMBER_DISPLAY_FORMAT_UNREAD: '数值的显示格式未还原，请核对原表。',
  XLSX_NUMBER_PRECISION_UNSAFE: '部分数值未能可靠读取，未作为确定事实。',
  XLSX_DATE_TIMEZONE_UNSPECIFIED: '表格中的日期时间未提供时区，请核对原表。',
  XLSX_ISSUES_TRUNCATED: '未完整列出所有读取缺口，请核对原表。',
};

export function xlsxCoverageMessages(source) {
  if (String(source?.extension || '').toLowerCase() !== '.xlsx' && !/\.xlsx$/i.test(source?.file_name || source?.fileName || '')) return [];
  const issues = Array.isArray(source?.issues) ? source.issues : [];
  const messages = [...new Set(issues
    .map(issue => labels[typeof issue === 'string' ? issue : issue?.code]).filter(Boolean))];
  if (issues.some(issue => !labels[typeof issue === 'string' ? issue : issue?.code])) messages.push('其他表格内容未完整读取，请核对原表。');
  if (source?.read_status === 'PARTIAL' && !messages.length) messages.push('部分表格内容未读取，请核对原表。');
  return messages;
}

export function xlsxErrorMessage(code) {
  return ({
    XLSX_INVALID_ZIP: '无法识别为可读取的 .xlsx 文件，文件可能损坏或受保护。请确认文件权限和格式后重试。',
    XLSX_ENCRYPTED_UNSUPPORTED: '当前方式不能读取加密的 Excel；请确认权限，并在允许的环境中提供可读取的 .xlsx 副本。',
    XLSX_MACRO_UNSUPPORTED: '表格包含宏，未导入。请提供不含宏的 .xlsx 文件。',
    XLSX_SOURCE_SIZE_INVALID: 'Excel 文件为空或超过 10 MiB，请拆分后重试。',
    XLSX_LIMIT_EXCEEDED: 'Excel 内容超过读取上限，未导入。请拆分后重试。',
    XLSX_OUTPUT_LIMIT: 'Excel 读取结果超过处理上限，未导入。请拆分后重试。',
    REQUIREMENT_XLSX_SOURCE_LIMIT: 'Excel 可读取内容超过本轮上限，未导入。请拆分后重试。',
    REQUIREMENT_XLSX_NO_READABLE_CELLS: 'Excel 中没有可作为来源的可见非公式单元格，未导入。请检查原表或补充其他资料。',
    XLSX_PYTHON_RUNTIME_MISSING: '本机 Excel 读取组件缺失或无法启动，未导入。请联系管理员修复安装后重试。',
    XLSX_WHEELS_INVALID: '本机 Excel 读取依赖不完整，未导入。请联系管理员修复安装后重试。',
    XLSX_READ_TIMEOUT: 'Excel 读取超时，未导入。请拆分表格后重试。',
    XLSX_READ_CANCELLED: '已取消 Excel 读取，未导入。',
    XLSX_ZIP_UNSAFE: 'Excel 文件结构未通过安全检查，未导入。请检查原文件后重试。',
    XLSX_XML_UNSAFE_OR_INVALID: 'Excel 内容未通过安全检查，未导入。请检查原文件后重试。',
    XLSX_XML_INVALID: 'Excel 内容格式无效，未导入。请检查原文件后重试。',
    XLSX_SHEET_NAME_DUPLICATE: 'Excel 中存在名称相同或仅大小写不同的工作表，未导入。请修改工作表名称后重试。',
    XLSX_SHEET_NAME_INVALID: 'Excel 工作表名称无效，未导入。请检查工作表名称后重试。',
    XLSX_INVALID_WORKBOOK: 'Excel 工作簿结构无效，未导入。请检查原文件后重试。',
    XLSX_INTEGRITY_FAILED: 'Excel 文件完整性检查失败，未导入。请检查原文件后重试。',
    XLSX_COMPRESSION_UNSUPPORTED: 'Excel 文件使用了不支持的压缩方式，未导入。请另存为标准 .xlsx 后重试。',
    XLSX_READ_FAILED: 'Excel 读取失败，未导入。请检查文件后重试，仍失败时联系管理员。',
  })[code] || '';
}
