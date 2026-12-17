-- Hand-written invariants that Drizzle cannot express. These protect financial and approval guarantees
-- even if application code has a bug.

-- 1. Full-text search over shared memory ---------------------------------------------------------
ALTER TABLE memory_entries
  ADD COLUMN search_tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(content, '')), 'B')
  ) STORED;
--> statement-breakpoint
CREATE INDEX memory_search_idx ON memory_entries USING GIN (search_tsv);
--> statement-breakpoint

-- 2. Budget ledger is append-only ----------------------------------------------------------------
CREATE FUNCTION nexora_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed (append-only)', TG_OP, TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER budget_ledger_append_only BEFORE UPDATE OR DELETE ON budget_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION nexora_block_mutation();
--> statement-breakpoint
CREATE TRIGGER execution_events_no_update BEFORE UPDATE ON execution_events
  FOR EACH ROW EXECUTE FUNCTION nexora_block_mutation();
--> statement-breakpoint

-- 3. Approval requests: the authorised operation is immutable; decisions are one-way ----------------
CREATE FUNCTION nexora_approval_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.proposed_params IS DISTINCT FROM OLD.proposed_params
     OR NEW.proposed_tool IS DISTINCT FROM OLD.proposed_tool
     OR NEW.action_hash IS DISTINCT FROM OLD.action_hash
     OR NEW.run_id IS DISTINCT FROM OLD.run_id
     OR NEW.step_id IS DISTINCT FROM OLD.step_id
     OR NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'approval % : the proposed operation is immutable after creation', OLD.id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'pending' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'approval % already decided (%): decisions cannot be changed or replayed', OLD.id, OLD.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'pending' AND (NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at) THEN
    RAISE EXCEPTION 'approval % decision metadata is immutable', OLD.id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.consumed_at IS NOT NULL AND OLD.consumed_at IS NULL AND NEW.status <> 'approved' THEN
    RAISE EXCEPTION 'approval % cannot be consumed unless approved', OLD.id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at THEN
    RAISE EXCEPTION 'approval % already consumed (replay blocked)', OLD.id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER approval_requests_guard BEFORE UPDATE ON approval_requests
  FOR EACH ROW EXECUTE FUNCTION nexora_approval_guard();
--> statement-breakpoint

-- 4. A gated tool call can only complete if its approval is approved, hash-matched and consumed -----
CREATE FUNCTION nexora_toolcall_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a approval_requests%ROWTYPE;
BEGIN
  IF NEW.status = 'completed' AND NEW.decision = 'require_approval' THEN
    IF NEW.approval_id IS NULL THEN
      RAISE EXCEPTION 'tool call % requires approval but none is linked', NEW.id USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT * INTO a FROM approval_requests WHERE id = NEW.approval_id;
    IF NOT FOUND OR a.status <> 'approved' OR a.action_hash <> NEW.action_hash THEN
      RAISE EXCEPTION 'tool call % executed without a matching approved approval', NEW.id USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER tool_calls_guard BEFORE INSERT OR UPDATE ON tool_calls
  FOR EACH ROW EXECUTE FUNCTION nexora_toolcall_guard();
--> statement-breakpoint

-- 5. Task dependencies can never form a cycle ----------------------------------------------------
CREATE FUNCTION nexora_task_dep_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    WITH RECURSIVE reach(id) AS (
      SELECT NEW.depends_on_task_id
      UNION
      SELECT d.depends_on_task_id FROM task_dependencies d JOIN reach r ON d.task_id = r.id
    ) SELECT 1 FROM reach WHERE id = NEW.task_id
  ) THEN
    RAISE EXCEPTION 'dependency cycle: task % cannot depend on %', NEW.task_id, NEW.depends_on_task_id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER task_dependencies_no_cycle BEFORE INSERT ON task_dependencies
  FOR EACH ROW EXECUTE FUNCTION nexora_task_dep_cycle();
--> statement-breakpoint

-- 6. Task status machine (mirrors @nexora/contracts TASK_TRANSITIONS) ------------------------------
CREATE FUNCTION nexora_task_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (
      (OLD.status = 'draft'              AND NEW.status IN ('queued','waiting_dependency','cancelled')) OR
      (OLD.status = 'queued'             AND NEW.status IN ('running','waiting_dependency','budget_blocked','cancelled','draft')) OR
      (OLD.status = 'running'            AND NEW.status IN ('completed','failed','awaiting_approval','budget_blocked','cancelled','queued')) OR
      (OLD.status = 'waiting_dependency' AND NEW.status IN ('queued','cancelled','failed')) OR
      (OLD.status = 'awaiting_approval'  AND NEW.status IN ('running','queued','failed','cancelled')) OR
      (OLD.status = 'budget_blocked'     AND NEW.status IN ('queued','cancelled','failed')) OR
      (OLD.status = 'failed'             AND NEW.status IN ('queued','draft')) OR
      (OLD.status = 'cancelled'          AND NEW.status IN ('draft'))
    ) THEN
      RAISE EXCEPTION 'illegal task transition % -> %', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER tasks_transition_guard BEFORE UPDATE ON tasks
  FOR EACH ROW EXECUTE FUNCTION nexora_task_transition();
