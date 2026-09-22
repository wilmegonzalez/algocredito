import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = path.join(projectRoot, 'src', 'app');
const coreRoot = path.join(appRoot, 'core');
const featuresRoot = path.join(appRoot, 'features');
const coreModelsRoot = path.join(coreRoot, 'models');
const legacyApiService = path.join(coreRoot, 'api.service');

function collectTypeScriptFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return collectTypeScriptFiles(entryPath);
    }
    return entry.isFile() && entry.name.endsWith('.ts') ? [entryPath] : [];
  });
}

function collectHtmlFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectHtmlFiles(entryPath);
    return entry.isFile() && entry.name.endsWith('.html') ? [entryPath] : [];
  });
}

function canStartRegularExpression(tokens) {
  const previous = tokens.at(-1);
  if (!previous) return true;
  if (previous.type === 'punctuator') {
    return /[({\[=,:;!?&|+\-*%^~<>]/.test(previous.value);
  }
  return (
    previous.type === 'identifier' &&
    /^(?:return|case|throw|else|do|typeof|instanceof|in|of|yield|await)$/.test(previous.value)
  );
}

function tokenize(source) {
  const tokens = [];
  let index = 0;
  let line = 1;

  while (index < source.length) {
    const character = source[index];
    const next = source[index + 1];

    if (/\s/.test(character)) {
      if (character === '\n') line += 1;
      index += 1;
      continue;
    }

    if (character === '/' && next === '/') {
      index += 2;
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }

    if (character === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] === '\n') line += 1;
        index += 1;
      }
      index = Math.min(index + 2, source.length);
      continue;
    }

    if (character === '/' && canStartRegularExpression(tokens)) {
      const start = index;
      const startLine = line;
      let inCharacterClass = false;
      index += 1;

      while (index < source.length) {
        const current = source[index];
        if (current === '\\') {
          index = Math.min(index + 2, source.length);
          continue;
        }
        if (current === '\n') break;
        if (current === '[') inCharacterClass = true;
        if (current === ']') inCharacterClass = false;
        index += 1;
        if (current === '/' && !inCharacterClass) {
          while (index < source.length && /[A-Za-z]/.test(source[index])) index += 1;
          break;
        }
      }

      tokens.push({ type: 'regex', value: '', index: start, line: startLine });
      continue;
    }

    if (character === "'" || character === '"' || character === '`') {
      const quote = character;
      const start = index;
      const startLine = line;
      let value = '';
      index += 1;

      while (index < source.length) {
        const current = source[index];
        if (current === '\\') {
          value += current;
          index += 1;
          if (index < source.length) {
            if (source[index] === '\n') line += 1;
            value += source[index];
            index += 1;
          }
          continue;
        }
        if (current === quote) {
          index += 1;
          break;
        }
        if (current === '\n') line += 1;
        value += current;
        index += 1;
      }

      tokens.push({
        type: quote === '`' ? 'template' : 'string',
        value,
        index: start,
        line: startLine
      });
      continue;
    }

    if (/[A-Za-z_$]/.test(character)) {
      const start = index;
      index += 1;
      while (index < source.length && /[A-Za-z0-9_$]/.test(source[index])) index += 1;
      tokens.push({ type: 'identifier', value: source.slice(start, index), index: start, line });
      continue;
    }

    tokens.push({ type: 'punctuator', value: character, index, line });
    index += 1;
  }

  return tokens;
}

function moduleSpecifiers(tokens) {
  const imports = [];
  const recordedIndexes = new Set();

  const record = (token) => {
    if (
      (token?.type === 'string' || token?.type === 'template') &&
      !recordedIndexes.has(token.index)
    ) {
      recordedIndexes.add(token.index);
      imports.push({ specifier: token.value, line: token.line });
    }
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== 'identifier') continue;

    if (token.value === 'require' && tokens[index - 1]?.value !== '.') {
      if (tokens[index + 1]?.value === '(') record(tokens[index + 2]);
      continue;
    }

    if (token.value !== 'import' && token.value !== 'export') continue;
    if (tokens[index - 1]?.value === '.') continue;

    if (token.value === 'import' && tokens[index + 1]?.value === '(') {
      record(tokens[index + 2]);
      continue;
    }

    if (token.value === 'import' && tokens[index + 1]?.type === 'string') {
      record(tokens[index + 1]);
      continue;
    }

    for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
      const candidate = tokens[cursor];
      if (candidate.value === ';') break;
      if (
        cursor > index + 1 &&
        candidate.type === 'identifier' &&
        (candidate.value === 'import' || candidate.value === 'export')
      ) {
        break;
      }
      if (candidate.type === 'identifier' && candidate.value === 'from') {
        record(tokens[cursor + 1]);
        break;
      }
    }
  }

  return imports;
}

function isWithin(candidate, directory) {
  const relative = path.relative(directory, candidate);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

function resolveLocalImport(importer, specifier) {
  if (!specifier.startsWith('.')) return null;
  const withoutSuffix = specifier.split(/[?#]/, 1)[0];
  return path.resolve(path.dirname(importer), withoutSuffix);
}

function removeModuleExtension(filePath) {
  return filePath.replace(/\.(?:[cm]?[jt]s)$/, '');
}

function hasPathSegment(specifier, segment) {
  const normalized = normalizeSpecifier(specifier);
  return normalized.split('/').some((part) => part.replace(/^[@#~]+/, '') === segment);
}

function normalizeSpecifier(specifier) {
  return specifier.replaceAll('\\', '/').split(/[?#]/, 1)[0];
}

function targetsFeatures(importer, specifier) {
  const resolved = resolveLocalImport(importer, specifier);
  return resolved ? isWithin(resolved, featuresRoot) : hasPathSegment(specifier, 'features');
}

function featureName(filePath) {
  if (!isWithin(filePath, featuresRoot)) return null;
  const relative = path.relative(featuresRoot, filePath);
  const [name] = relative.split(path.sep);
  return name && name !== '..' ? name : null;
}

function stronglyConnectedComponents(graph) {
  const nodes = new Set(graph.keys());
  for (const targets of graph.values()) {
    for (const target of targets) nodes.add(target);
  }

  let nextIndex = 0;
  const indexes = new Map();
  const lowLinks = new Map();
  const stack = [];
  const onStack = new Set();
  const components = [];

  const visit = (node) => {
    indexes.set(node, nextIndex);
    lowLinks.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);

    for (const target of graph.get(node) ?? []) {
      if (!indexes.has(target)) {
        visit(target);
        lowLinks.set(node, Math.min(lowLinks.get(node), lowLinks.get(target)));
      } else if (onStack.has(target)) {
        lowLinks.set(node, Math.min(lowLinks.get(node), indexes.get(target)));
      }
    }

    if (lowLinks.get(node) !== indexes.get(node)) return;
    const component = [];
    let member;
    do {
      member = stack.pop();
      onStack.delete(member);
      component.push(member);
    } while (member !== node);
    components.push(component);
  };

  for (const node of [...nodes].sort()) {
    if (!indexes.has(node)) visit(node);
  }
  return components;
}

function targetsLegacyCoreImport(importer, specifier) {
  const resolved = resolveLocalImport(importer, specifier);
  if (resolved) {
    return isWithin(resolved, coreModelsRoot) || removeModuleExtension(resolved) === legacyApiService;
  }

  const normalized = normalizeSpecifier(specifier).replace(/^[@#~]+/, '');
  return (
    /(?:^|\/)core\/models(?:\/|$)/.test(normalized) ||
    /(?:^|\/)core\/api\.service(?:\.[cm]?[jt]s)?$/.test(normalized)
  );
}

function isProductionFile(relativePath) {
  return !relativePath.endsWith('.spec.ts') && !relativePath.endsWith('.d.ts');
}

function isPage(relativePath) {
  const fileName = path.posix.basename(relativePath);
  return (
    relativePath.split('/').includes('pages') ||
    /(?:^|[.-])page(?:[.-].*)?\.ts$/.test(fileName)
  );
}

function isRoute(relativePath) {
  const fileName = path.posix.basename(relativePath);
  return (
    relativePath.split('/').includes('routes') ||
    /(?:^|[.-])(?:route|routes|routing)(?:[.-]module)?\.ts$/.test(fileName)
  );
}

function isController(relativePath) {
  return relativePath.split('/').includes('controllers') || relativePath.endsWith('.controller.ts');
}

function sqlStatement(stringValue) {
  const value = stringValue.replace(/\\(?:r?n|t)/g, ' ').trim();
  const patterns = [
    /^(?:INSERT\s+INTO|DELETE\s+FROM)\s+[A-Za-z_"`\[]/i,
    /^UPDATE\s+[A-Za-z_"`\[][\s\S]{0,500}?\s+SET\s+[A-Za-z_"`\[]/i,
    /^(?:CREATE|ALTER|DROP|TRUNCATE)\s+(?:TABLE|INDEX|VIEW|SCHEMA|FUNCTION|POLICY|TYPE)\b/i,
    /^WITH\s+[A-Za-z_][\w$]*\s+AS\s*\([\s\S]{0,1000}\bSELECT\b/i
  ];

  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (match) return match[0].trim().split(/\s+/, 2).join(' ');
  }

  const select = value.match(/^(SELECT)\b[\s\S]{1,1000}?\b(FROM)\s+[A-Za-z_"`\[]/i);
  if (select) {
    const looksLikeTitleCaseProse =
      select[1] === 'Select' &&
      select[2] === 'from' &&
      !/[*`,;"\[\]$]|(?:=|<>|<=|>=)|\b(?:WHERE|JOIN|GROUP\s+BY|ORDER\s+BY|LIMIT|OFFSET|HAVING|UNION)\b/.test(
        value
      );
    return looksLikeTitleCaseProse ? null : 'SELECT ... FROM';
  }

  const scalarSelect = value.match(
    /^(SELECT)\s+(?:\d+(?:\.\d+)?|(?:NOW|CURRENT_DATE|CURRENT_TIME|CURRENT_TIMESTAMP)(?:\(\s*\))?)\s*;?\s*$/i
  );
  return scalarSelect && scalarSelect[1] !== 'Select' ? 'SELECT scalar' : null;
}

const violations = [];
const files = collectTypeScriptFiles(appRoot).sort();
const featureDependencies = new Map();

for (const file of files) {
  const relativePath = path.relative(projectRoot, file).split(path.sep).join('/');
  const source = readFileSync(file, 'utf8');
  const tokens = tokenize(source);
  const imports = moduleSpecifiers(tokens);

  for (const imported of imports) {
    if (isWithin(file, coreRoot) && targetsFeatures(file, imported.specifier)) {
      violations.push({
        file: relativePath,
        line: imported.line,
        rule: 'core-to-features',
        detail: `core cannot import features (${imported.specifier})`
      });
    }
    if (targetsLegacyCoreImport(file, imported.specifier)) {
      violations.push({
        file: relativePath,
        line: imported.line,
        rule: 'legacy-core-import',
        detail: `import ${imported.specifier} must use the owning feature or shared model`
      });
    }

    if (isProductionFile(relativePath)) {
      const sourceFeature = featureName(file);
      const resolvedImport = resolveLocalImport(file, imported.specifier);
      const targetFeature = resolvedImport ? featureName(resolvedImport) : null;
      if (sourceFeature && targetFeature && sourceFeature !== targetFeature) {
        const dependencies = featureDependencies.get(sourceFeature) ?? new Set();
        dependencies.add(targetFeature);
        featureDependencies.set(sourceFeature, dependencies);
      }
    }
  }

  if (!isProductionFile(relativePath)) continue;

  const explicitAny = tokens.find(
    (token) => token.type === 'identifier' && token.value === 'any'
  );
  if (explicitAny) {
    violations.push({
      file: relativePath,
      line: explicitAny.line,
      rule: 'explicit-any',
      detail: 'production code must narrow unknown values instead of using any'
    });
  }

  const directHttpClient = tokens.find(
    (token) => token.type === 'identifier' && token.value === 'HttpClient'
  );
  const importsAngularHttp = imports.some(
    ({ specifier }) => normalizeSpecifier(specifier) === '@angular/common/http'
  );
  if (
    (isRoute(relativePath) || isPage(relativePath)) &&
    importsAngularHttp &&
    directHttpClient
  ) {
    violations.push({
      file: relativePath,
      line: directHttpClient.line,
      rule: 'http-in-route-or-page',
      detail: 'routes and pages must delegate HTTP access to data-access services'
    });
  }

  if (isController(relativePath) || isPage(relativePath)) {
    for (const token of tokens) {
      if (token.type !== 'string' && token.type !== 'template') continue;
      const statement = sqlStatement(token.value);
      if (!statement) continue;
      violations.push({
        file: relativePath,
        line: token.line,
        rule: 'sql-in-controller-or-page',
        detail: `controllers and pages cannot contain SQL (${statement})`
      });
      break;
    }
  }
}

for (const component of stronglyConnectedComponents(featureDependencies)) {
  const hasSelfReference = component.length === 1
    && featureDependencies.get(component[0])?.has(component[0]);
  if (component.length < 2 && !hasSelfReference) continue;
  const members = new Set(component);
  const edges = component
    .sort()
    .flatMap((source) => [...(featureDependencies.get(source) ?? [])]
      .filter((target) => members.has(target))
      .sort()
      .map((target) => `${source} -> ${target}`));
  violations.push({
    file: 'src/app/features',
    line: 1,
    rule: 'feature-cycle',
    detail: `cyclic feature dependencies: ${edges.join(', ')}`
  });
}

/* La navegación de espacios de trabajo es comportamiento, no decoración.
   Toda opción debe ser un botón seguro, accesible y enlazado a una acción real. */
for (const file of collectHtmlFiles(featuresRoot).sort()) {
  const source = readFileSync(file, 'utf8');
  const relativePath = path.relative(projectRoot, file).split(path.sep).join('/');
  const navigationPattern = /<nav\b[^>]*class="[^"]*\bworkspace-navigation\b[^"]*"[^>]*>([\s\S]*?)<\/nav>/g;
  for (const navigation of source.matchAll(navigationPattern)) {
    const navigationSource = navigation[1];
    const navigationLine = source.slice(0, navigation.index).split('\n').length;
    const buttons = [...navigationSource.matchAll(/<button\b([\s\S]*?)>([\s\S]*?)<\/button>/g)];
    if (!buttons.length) {
      violations.push({
        file: relativePath,
        line: navigationLine,
        rule: 'workspace-navigation-empty',
        detail: 'workspace navigation must contain actionable buttons'
      });
      continue;
    }
    for (const button of buttons) {
      const attributes = button[1];
      const content = button[2];
      const line = navigationLine + navigationSource.slice(0, button.index).split('\n').length - 1;
      if (!/\btype="button"/.test(attributes)) {
        violations.push({
          file: relativePath,
          line,
          rule: 'workspace-navigation-button-type',
          detail: 'workspace navigation buttons must use type="button"'
        });
      }
      if (!/\(click\)=|\[routerLink\]=|\brouterLink=/.test(attributes)) {
        violations.push({
          file: relativePath,
          line,
          rule: 'workspace-navigation-inert',
          detail: 'workspace navigation button has no click or route action'
        });
      }
      if (!/\[attr\.aria-(?:selected|current)\]=/.test(attributes)) {
        violations.push({
          file: relativePath,
          line,
          rule: 'workspace-navigation-state',
          detail: 'workspace navigation button must expose its selected state'
        });
      }
      if (!/<strong\b/.test(content) || !/<small\b/.test(content)) {
        violations.push({
          file: relativePath,
          line,
          rule: 'workspace-navigation-label',
          detail: 'workspace navigation options require a label and short description'
        });
      }
    }
  }

  const segmentedPattern = /<(?:div|nav)\b[^>]*class="[^"]*\bsegmented-control\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|nav)>/g;
  for (const control of source.matchAll(segmentedPattern)) {
    const controlSource = control[1];
    const controlLine = source.slice(0, control.index).split('\n').length;
    const buttons = [...controlSource.matchAll(/<button\b([\s\S]*?)>/g)];
    for (const button of buttons) {
      const attributes = button[1];
      const line = controlLine + controlSource.slice(0, button.index).split('\n').length - 1;
      if (!/\btype="button"/.test(attributes) || !/\(click\)=/.test(attributes)) {
        violations.push({
          file: relativePath,
          line,
          rule: 'segmented-control-inert',
          detail: 'segmented control options require type="button" and a click action'
        });
      }
      if (!/\[attr\.aria-(?:pressed|selected)\]=/.test(attributes)) {
        violations.push({
          file: relativePath,
          line,
          rule: 'segmented-control-state',
          detail: 'segmented control options must expose their selected state'
        });
      }
    }
  }
}

const reportedViolations = process.argv.includes('--workspace-navigation-only')
  ? violations.filter(({ rule }) => rule.startsWith('workspace-navigation-') || rule.startsWith('segmented-control-'))
  : violations;

if (reportedViolations.length > 0) {
  console.error(`Architecture check failed with ${reportedViolations.length} violation(s):`);
  for (const violation of reportedViolations) {
    console.error(`${violation.file}:${violation.line} [${violation.rule}] ${violation.detail}`);
  }
  process.exitCode = 1;
} else {
  const scope = process.argv.includes('--workspace-navigation-only')
    ? 'workspace navigation contract'
    : `${files.length} TypeScript files`;
  console.log(`Architecture check passed (${scope} checked).`);
}
