/**
 * Lightweight Undo / Redo Command History with optional key-based coalescing
 * so continuous slider/color-picker drags collapse into a single undo step.
 */
export class HistoryManager {
  constructor(onChange = () => {}, maxDepth = 100) {
    this.undoStack = [];
    this.redoStack = [];
    this.maxDepth = maxDepth;
    this.onChange = onChange;
    this.dirty = false;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this._notify();
  }

  markSaved() {
    this.dirty = false;
    this._notify();
  }

  /**
   * Push a command ({ label, coalesceKey?, apply(), undo() }).
   * If coalesceKey matches the top command within 900ms, update its `apply` function in place.
   */
  push(command, alreadyApplied = false) {
    if (!alreadyApplied) {
      command.apply();
    }

    const now = performance.now();
    const top = this.undoStack[this.undoStack.length - 1];

    if (
      top &&
      command.coalesceKey &&
      top.coalesceKey === command.coalesceKey &&
      now - (top.timestamp || 0) < 900
    ) {
      top.apply = command.apply;
      top.timestamp = now;
    } else {
      command.timestamp = now;
      this.undoStack.push(command);
      if (this.undoStack.length > this.maxDepth) {
        this.undoStack.shift();
      }
    }

    this.redoStack = [];
    this.dirty = true;
    this._notify();
  }

  undo() {
    if (!this.canUndo) return null;
    const cmd = this.undoStack.pop();
    cmd.undo();
    this.redoStack.push(cmd);
    this.dirty = this.undoStack.length > 0;
    this._notify();
    return cmd;
  }

  redo() {
    if (!this.canRedo) return null;
    const cmd = this.redoStack.pop();
    cmd.apply();
    this.undoStack.push(cmd);
    this.dirty = true;
    this._notify();
    return cmd;
  }

  _notify() {
    this.onChange({
      canUndo: this.canUndo,
      canRedo: this.canRedo,
      dirty: this.dirty,
      undoLabel: this.undoStack[this.undoStack.length - 1]?.label || '',
      redoLabel: this.redoStack[this.redoStack.length - 1]?.label || '',
    });
  }
}
