const kinds = new Set(['active', 'archive', 'search', 'detail']);

function object(value) {
  return value !== null && typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function id(value) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('expected a nonempty string ID');
  return value;
}

function cloneJSON(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))) return value;
  if ((!Array.isArray(value) && !object(value)) || ancestors.has(value)) {
    throw new TypeError('rows must contain plain, acyclic JSON data');
  }
  ancestors.add(value);
  let copy;
  if (Array.isArray(value)) {
    copy = Array.from(value, item => cloneJSON(item, ancestors));
  } else {
    copy = Object.fromEntries(Object.keys(value).sort().map(key => [key, cloneJSON(value[key], ancestors)]));
  }
  ancestors.delete(value);
  return copy;
}

function rowCopy(value) {
  if (!object(value) || !Object.hasOwn(value, 'id') || !Object.hasOwn(value, 'archived') ||
      typeof value.archived !== 'boolean') throw new TypeError('row requires id and boolean archived');
  id(value.id);
  return cloneJSON(value);
}

function validatedBatch(rows, request) {
  if (!Array.isArray(rows)) throw new TypeError('response must be an array');
  const batch = new Map();
  for (const value of rows) {
    const row = rowCopy(value);
    if ((request.kind === 'active' && row.archived) || (request.kind === 'archive' && !row.archived) ||
        (request.kind === 'detail' && request.id !== row.id)) {
      throw new TypeError('row does not match its request scope');
    }
    const old = batch.get(row.id);
    if (old && JSON.stringify(old) !== JSON.stringify(row)) {
      throw new TypeError('conflicting rows with the same ID in one response');
    }
    batch.set(row.id, row);
  }
  return batch;
}

export class TaskListStore {
  #clock = 0;
  #pending = new Map();
  #rows = new Map();
  #seenAt = new Map();
  #deleted = new Set();
  #activeAt = 0;

  #tick() {
    if (this.#clock >= Number.MAX_SAFE_INTEGER) throw new RangeError('logical clock exhausted');
    return ++this.#clock;
  }

  begin(request) {
    if (!object(request) || !kinds.has(request.kind)) throw new TypeError('unknown request kind');
    const {kind} = request;
    const allowed = kind === 'detail' ? ['kind', 'id'] : ['kind'];
    if (Object.keys(request).some(key => !allowed.includes(key))) throw new TypeError('unexpected request field');
    const target = kind === 'detail' ? id(request.id) : null;
    const token = this.#tick();
    this.#pending.set(token, {kind, id: target});
    return token;
  }

  cancel(token) {
    return this.#pending.delete(token);
  }

  fail(token) {
    return this.#pending.delete(token);
  }

  upsert(value) {
    const row = rowCopy(value);
    const stamp = this.#tick();
    this.#rows.set(row.id, row);
    this.#seenAt.set(row.id, stamp);
    this.#deleted.delete(row.id);
  }

  remove(value) {
    const key = id(value);
    const stamp = this.#tick();
    this.#rows.delete(key);
    this.#seenAt.set(key, stamp);
    this.#deleted.add(key);
  }

  complete(token, rows) {
    const req = this.#pending.get(token);
    if (!req) return false;
    if (req.kind === 'active' && token < this.#activeAt) {
      this.#pending.delete(token);
      return false;
    }
    // Validate and copy the entire response before it can affect any row.
    const batch = validatedBatch(rows, req);

    if (req.kind === 'active') {
      this.#activeAt = token;
      for (const [key, old] of this.#rows) {
        if (!old.archived && !batch.has(key) && this.#seenAt.get(key) <= token) {
          this.#rows.delete(key);
          this.#seenAt.set(key, token);
        }
      }
    }
    for (const [key, row] of batch) {
      if (this.#deleted.has(key) || token < (this.#seenAt.get(key) ?? 0)) continue;
      // A later full active list also rules out older unseen active rows.
      if (!row.archived && token < this.#activeAt) continue;
      this.#rows.set(key, row);
      this.#seenAt.set(key, token);
    }
    this.#pending.delete(token);
    return true;
  }

  snapshot() {
    const active = [], archived = [];
    for (const key of [...this.#rows.keys()].sort()) {
      const row = this.#rows.get(key);
      (row.archived ? archived : active).push(cloneJSON(row));
    }
    return {active, archived};
  }
}

function fields(event, required) {
  if (!object(event) || Object.keys(event).length !== required.length ||
      !required.every(key => Object.hasOwn(event, key))) throw new TypeError('incorrect event fields');
}

export function replay(document) {
  fields(document, ['events']);
  if (!Array.isArray(document.events)) throw new TypeError('expected an events array');
  const store = new TaskListStore(), requests = new Map(), checkpoints = [];
  for (const [i, event] of document.events.entries()) {
    try {
      if (!object(event)) throw new TypeError('expected an event object');
      switch (event.op) {
        case 'begin': {
          fields(event, event.kind === 'detail' ? ['op','key','kind','id'] : ['op','key','kind']);
          const key = id(event.key);
          if (requests.has(key)) throw new TypeError('reused request key');
          const kind = event.kind;
          requests.set(key, store.begin(kind === 'detail' ? {kind, id:event.id} : {kind}));
          break;
        }
        case 'complete':
        case 'cancel':
        case 'fail': {
          fields(event, event.op === 'complete' ? ['op','key','rows'] : ['op','key']);
          const token = requests.get(id(event.key));
          if (token === undefined) throw new TypeError('unknown request key');
          if (event.op === 'complete') store.complete(token, event.rows);
          else if (event.op === 'cancel') store.cancel(token);
          else store.fail(token);
          break;
        }
        case 'upsert':
          fields(event, ['op','row']); store.upsert(event.row); break;
        case 'delete':
          fields(event, ['op','id']); store.remove(event.id); break;
        case 'checkpoint':
          fields(event, ['op','name']);
          checkpoints.push({name:id(event.name), ...store.snapshot()}); break;
        default: throw new TypeError('unknown event operation');
      }
    } catch (error) {
      throw new TypeError(`event ${i + 1}: ${error.message}`);
    }
  }
  return {final:store.snapshot(), checkpoints};
}
