/** Definite errors shared by stylesheet, inline and inspector CSS. Pass unquoted values only. */
export function cssLiteralProblem(name: string, bare: string): string | undefined {
  if (name.toLowerCase() === 'object-position' && /^(?:start|end)$/i.test(bare))
    return `Use left, center, right or a percentage for object-position. Browsers ignore “${bare}” here.`;
  if (/^padding(?:-(?:(?:block|inline)(?:-start|-end)?|top|left|right|bottom))?$/i.test(name)) {
    for (const part of bare.split(/\s+/)) {
      if (/^[+-]?(?:\d*\.)?\d+$/.test(part) && Number(part) !== 0 && !/[()]/.test(bare))
        return `“${name}” needs a length unit or percentage on “${part}”.`;
      if (!/[()]/.test(bare) && /^-(?:\d*\.)?\d+[%a-z]+$/i.test(part) && parseFloat(part) < 0)
        return `Padding cannot be negative. Use margin to move an element.`;
    }
  }
  if (
    name.toLowerCase() === 'display' &&
    /^[a-z-]+$/i.test(bare) &&
    !/^(?:none|contents|block|inline|run-in|flow|flow-root|inline-block|list-item|table|inline-table|table-(?:row|row-group|column|column-group|header-group|footer-group|cell|caption)|flex|inline-flex|grid|inline-grid|ruby|ruby-(?:base|text|base-container|text-container)|math|inherit|initial|unset|revert|revert-layer|revert-rule|masonry|grid-lanes|inline-grid-lanes|-.*)$/i.test(
      bare
    )
  )
    return `Check the display value “${bare}”.`;
  const id = bare.match(/(?:^|[\s,(])((?:color|font|text|space|container|radius|border|shadow)\.[a-z0-9][\w.-]*)(?=$|[\s,)])/i)?.[1];
  if (id) return `“${id}” is a site style ID. In CSS, read the corresponding variable with var() or write a CSS value.`;
}
