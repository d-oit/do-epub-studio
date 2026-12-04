/**
 * XML primitives for EPUB annotation export parsing (saxes wrapper + helpers).
 *
 * Kept out of `annotation-export-xml.ts` (ADR-278 shrink-only ratchet): this
 * layer is the generic serialization/parsing toolkit; the main module owns
 * document-level parsing (`parseContainerRootfile`, `parsePackageDocument`,
 * `validateEncryptionFile`, `getSpineTargets`) and re-exports these helpers so
 * its public API is unchanged.
 */
import { SaxesParser } from 'saxes';

export interface XmlTag {
  name: string;
  attributes: Record<string, string>;
}

export interface XmlHandlers {
  open?: (tag: XmlTag, stack: readonly string[], depth: number) => void;
  close?: (tag: XmlTag, stack: readonly string[], depth: number, position: number) => void;
  text?: (value: string, stack: readonly string[]) => void;
}

export function localName(name: string): string {
  const separator = name.lastIndexOf(':');
  return separator < 0 ? name : name.slice(separator + 1);
}

export function elementPrefix(name: string): string {
  const separator = name.lastIndexOf(':');
  return separator < 0 ? '' : name.slice(0, separator + 1);
}

export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

export function attribute(tag: XmlTag, name: string): string | null {
  const value = tag.attributes[name];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function hasToken(value: string, token: string): boolean {
  let start = 0;
  for (let index = 0; index <= value.length; index++) {
    const character = value[index];
    const whitespace =
      character === undefined ||
      character === ' ' ||
      character === '\t' ||
      character === '\r' ||
      character === '\n';
    if (!whitespace) continue;
    if (value.slice(start, index) === token) return true;
    start = index + 1;
  }
  return false;
}

export function parseXml(xml: string, fileName: string, handlers: XmlHandlers): void {
  const stack: string[] = [];
  let parseError: Error | null = null;
  const parser = new SaxesParser({ xmlns: false, position: true, fileName });
  parser.on('error', (error) => {
    parseError ??= error;
  });
  parser.on('doctype', (doctype) => {
    if (doctype.includes('[')) {
      parseError ??= new Error(`${fileName} must not declare internal entities`);
    }
  });
  parser.on('opentag', (tag) => {
    if (parseError) return;
    const depth = stack.length + 1;
    handlers.open?.(tag, stack, depth);
    stack.push(tag.name);
  });
  parser.on('text', (text) => {
    if (!parseError) handlers.text?.(text, stack);
  });
  parser.on('cdata', (text) => {
    if (!parseError) handlers.text?.(text, stack);
  });
  parser.on('closetag', (tag) => {
    if (parseError) return;
    const depth = stack.length;
    if (stack[depth - 1] !== tag.name) {
      parseError = new Error(`${fileName} has mismatched XML elements`);
      return;
    }
    handlers.close?.(tag, stack, depth, parser.position);
    stack.pop();
  });

  try {
    parser.write(xml).close();
  } catch (error) {
    parseError ??= error instanceof Error ? error : new Error(String(error));
  }
  if (parseError) throw new TypeError(`Invalid ${fileName}: ${parseError.message}`);
  if (stack.length > 0) throw new TypeError(`Invalid ${fileName}: unclosed XML elements`);
}

export function closeTagStart(xml: string, tagName: string, parserPosition: number): number {
  const marker = `</${tagName}`;
  const offset = xml.lastIndexOf(marker, parserPosition);
  const next = xml[offset + marker.length];
  if (
    offset < 0 ||
    (next !== '>' && next !== ' ' && next !== '\t' && next !== '\r' && next !== '\n')
  ) {
    throw new TypeError(`Could not locate closing ${tagName} tag`);
  }
  return offset;
}

export function insertBefore(xml: string, offset: number, value: string): string {
  return `${xml.slice(0, offset)}${value}${xml.slice(offset)}`;
}
