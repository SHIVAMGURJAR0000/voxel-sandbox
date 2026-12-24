// Thin WebSocket client for multiplayer. The server is authoritative for
// block edits and player presence; this class only transports messages and
// hands parsed events to callbacks - main.js decides what to do with them
// (apply a remote block change, move a remote player avatar, etc).
export class NetClient {
  constructor({
    url, username, mode = 'survival', ticket = null, onKicked, onWelcome, onPlayerJoin, onPlayerLeave, onPlayerUpdate, onBlockChange, onChat,
    onDisconnect, onError, onMobSpawn, onMobsUpdate, onMobDespawn, onMobHurt, onMobAttackPlayer,
    onLootDrop, onTimeSync, onPlayerAttackedBy, onGunHitYou, onArcadeKillFeed, onArcadeScoreboard, onGunTracer,
    onMessage,
  }) {
    this.url = url;
    this.username = username;
    this.mode = mode;
    this.ticket = ticket; // hub join ticket (see server/hubLink.js); null for the old unauthenticated servers
    this.refusal = null;  // why the server refused us, if it said
    this.ws = null;
    this.id = null;
    this.connected = false;
    this.callbacks = {
      onKicked, onWelcome, onPlayerJoin, onPlayerLeave, onPlayerUpdate, onBlockChange, onChat, onDisconnect, onError,
      onMobSpawn, onMobsUpdate, onMobDespawn, onMobHurt, onMobAttackPlayer, onLootDrop, onTimeSync,
      onPlayerAttackedBy, onGunHitYou, onArcadeKillFeed, onArcadeScoreboard, onGunTracer, onMessage,
    };
  }

  connect(timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.disconnect();
        reject(new Error('Connection timed out'));
      }, timeoutMs);

      let ws;
      try {
        ws = new WebSocket(this.url);
      } catch (e) {
        clearTimeout(timer);
        reject(e);
        return;
      }
      this.ws = ws;

      ws.onopen = () => {
        this._send({ type: 'hello', username: this.username, mode: this.mode, ...(this.ticket ? { ticket: this.ticket } : {}) });
      };

      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type === 'error' && !settled) this.refusal = msg.message || null;
        if (msg.type === 'welcome' && !settled) {
          settled = true;
          clearTimeout(timer);
          this.id = msg.id;
          this.connected = true;
          resolve(msg);
        }
        this._handleMessage(msg);
      };

      ws.onclose = () => {
        this.connected = false;
        this.callbacks.onDisconnect?.();
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(this.refusal || 'Connection closed before joining'));
        }
      };

      ws.onerror = () => {
        this.callbacks.onError?.();
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('Could not reach server'));
        }
      };
    });
  }

  _handleMessage(msg) {
    switch (msg.type) {
      case 'playerJoin': this.callbacks.onPlayerJoin?.(msg); break;
      case 'playerLeave': this.callbacks.onPlayerLeave?.(msg); break;
      case 'playerUpdate': this.callbacks.onPlayerUpdate?.(msg); break;
      case 'blockChange': this.callbacks.onBlockChange?.(msg); break;
      case 'chat': this.callbacks.onChat?.(msg); break;
      case 'mobSpawn': this.callbacks.onMobSpawn?.(msg); break;
      case 'mobsUpdate': this.callbacks.onMobsUpdate?.(msg); break;
      case 'mobDespawn': this.callbacks.onMobDespawn?.(msg); break;
      case 'mobHurt': this.callbacks.onMobHurt?.(msg); break;
      case 'mobAttackPlayer': this.callbacks.onMobAttackPlayer?.(msg); break;
      case 'lootDrop': this.callbacks.onLootDrop?.(msg); break;
      case 'timeSync': this.callbacks.onTimeSync?.(msg); break;
      case 'playerAttackedBy': this.callbacks.onPlayerAttackedBy?.(msg); break;
      case 'gunHitYou': this.callbacks.onGunHitYou?.(msg); break;
      case 'arcadeKillFeed': this.callbacks.onArcadeKillFeed?.(msg); break;
      case 'arcadeScoreboard': this.callbacks.onArcadeScoreboard?.(msg); break;
      case 'gunTracer': this.callbacks.onGunTracer?.(msg); break;
      case 'kicked': this.callbacks.onKicked?.(msg); break;
      default: this.callbacks.onMessage?.(msg); // blocks, chests, breeding - see creation.js
    }
  }

  send(msg) {
    this._send(msg);
  }

  sendPlayerState(x, y, z, yaw, pitch, ride = null, held = 0, swing = false, paint = null, emote = 0) {
    this._send({ type: 'playerState', x, y, z, yaw, pitch, ride, held, swing, paint, emote });
  }

  sendBlockChange(x, y, z, blockId) {
    this._send({ type: 'blockChange', x, y, z, blockId });
  }

  sendChat(text) {
    this._send({ type: 'chat', text });
  }

  sendMobAttack(mobId, damage) {
    this._send({ type: 'mobAttack', mobId, damage });
  }

  sendPlayerAttack(targetId, damage) {
    this._send({ type: 'playerAttack', targetId, damage });
  }

  sendGunHit(targetId, damage, weaponName) {
    this._send({ type: 'gunHit', targetId, damage, weaponName });
  }

  sendArcadeDeathReport(killerId) {
    this._send({ type: 'arcadeDeathReport', killerId });
  }

  // Cosmetic-only, sent on every shot (hit or miss) so other arcade players
  // can see the tracer/muzzle flash too - sendGunHit above is the one that
  // actually deals damage, this one is purely "here's what my shot looked
  // like" for everyone else's view.
  sendGunFired(ox, oy, oz, dx, dy, dz, range) {
    this._send({ type: 'gunFired', ox, oy, oz, dx, dy, dz, range });
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  disconnect() {
    if (this.ws) {
      try { this.ws.onopen = this.ws.onmessage = this.ws.onclose = this.ws.onerror = null; this.ws.close(); } catch {}
      this.ws = null;
    }
    this.connected = false;
  }
}
