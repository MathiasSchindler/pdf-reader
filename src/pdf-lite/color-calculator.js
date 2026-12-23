const arithmetic = {
  add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => a / b,
  idiv: (a, b) => Math.trunc(a / b), mod: (a, b) => a % b, exp: (a, b) => a ** b,
  atan: (a, b) => (Math.atan2(a, b) / Math.PI * 180 + 360) % 360,
  eq: (a, b) => a === b, ne: (a, b) => a !== b, gt: (a, b) => a > b, ge: (a, b) => a >= b,
  lt: (a, b) => a < b, le: (a, b) => a <= b,
  and: (a, b) => typeof a === "boolean" && typeof b === "boolean" ? a && b : a & b,
  or: (a, b) => typeof a === "boolean" && typeof b === "boolean" ? a || b : a | b,
  xor: (a, b) => typeof a === "boolean" && typeof b === "boolean" ? a !== b : a ^ b,
  bitshift: (a, b) => b < 0 ? a >>> -b : a << b,
};
const unary = {
  abs: Math.abs, neg: (a) => -a, ceiling: Math.ceil, floor: Math.floor, round: Math.round,
  truncate: Math.trunc, sqrt: Math.sqrt, sin: (a) => Math.sin(a * Math.PI / 180),
  cos: (a) => Math.cos(a * Math.PI / 180), ln: Math.log, log: Math.log10,
  cvi: Math.trunc, cvr: Number, not: (a) => typeof a === "boolean" ? !a : ~a,
};
const structural = new Set(["if", "ifelse", "copy", "dup", "exch", "index", "pop", "roll"]);

export function compileColorCalculator(source, outputCount, charge) {
  if (source.length > 8192) return null;
  const root = [], nesting = [root];
  for (const match of source.matchAll(/%[^\r\n]*|[{}]|[^\s{}%]+/g)) {
    const token = match[0], procedure = nesting.at(-1);
    if (token[0] === "%") continue;
    if (token === "{") {
      if (nesting.length >= 16) return null;
      const block = [];
      procedure.push(block);
      nesting.push(block);
    } else if (token === "}") {
      if (nesting.length < 2) return null;
      nesting.pop();
    } else if (token === "true" || token === "false") {
      procedure.push(token === "true");
    } else if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(token) && Number.isFinite(Number(token))) {
      procedure.push(Number(token));
    } else if (Object.hasOwn(arithmetic, token) || Object.hasOwn(unary, token) || structural.has(token)) {
      procedure.push(token);
    } else {
      return null;
    }
  }
  if (nesting.length !== 1 || root.length !== 1 || !Array.isArray(root[0])) return null;
  return (input) => {
    const stack = [...input];
    let remaining = 1024;
    const pop = () => {
      if (!stack.length) throw new Error("PDF color calculator stack underflow");
      return stack.pop();
    };
    const integer = () => {
      const value = pop();
      if (!Number.isInteger(value)) throw new Error("PDF color calculator expected an integer");
      return value;
    };
    const check = (condition) => {
      if (!condition) throw new Error("Invalid PDF color calculator operands");
    };
    const run = (tokens) => {
      for (const token of tokens) {
        charge();
        if (--remaining < 0 || stack.length > 128) throw new Error("PDF color calculator complexity limit");
        if (typeof token !== "string") {
          stack.push(token);
        } else if (Object.hasOwn(arithmetic, token)) {
          const b = pop(), a = pop();
          check(!Array.isArray(a) && !Array.isArray(b));
          const value = arithmetic[token](a, b);
          check(typeof value === "boolean" || Number.isFinite(value));
          stack.push(value);
        } else if (Object.hasOwn(unary, token)) {
          const a = pop();
          check(!Array.isArray(a));
          const value = unary[token](a);
          check(typeof value === "boolean" || Number.isFinite(value));
          stack.push(value);
        } else if (token === "if" || token === "ifelse") {
          const other = token === "ifelse" ? pop() : [];
          const yes = pop(), condition = pop();
          check(Array.isArray(yes) && Array.isArray(other) && typeof condition === "boolean");
          run(condition ? yes : other);
        } else if (token === "dup") {
          check(stack.length > 0);
          stack.push(stack.at(-1));
        } else if (token === "exch") {
          const b = pop(), a = pop();
          stack.push(b, a);
        } else if (token === "pop") {
          pop();
        } else if (token === "index") {
          const index = integer();
          check(index >= 0 && index < stack.length);
          stack.push(stack.at(-1 - index));
        } else if (token === "copy") {
          const count = integer();
          check(count >= 0 && count <= stack.length && stack.length + count <= 128);
          if (count) stack.push(...stack.slice(-count));
        } else if (token === "roll") {
          const shift = integer(), count = integer();
          check(count >= 0 && count <= stack.length);
          if (count > 1) {
            const amount = (shift % count + count) % count;
            if (amount) stack.splice(stack.length - count, 0, ...stack.splice(-amount));
          }
        }
      }
    };
    run(root[0]);
    const output = stack.slice(-outputCount);
    check(output.length === outputCount && output.every(Number.isFinite));
    return output;
  };
}
