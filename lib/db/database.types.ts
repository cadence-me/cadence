export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      account_sync_apply_receipts: {
        Row: {
          base_cursor: number | null
          baseline_fingerprint: string
          created_at: string
          hosted_fingerprint: string
          idempotency_key: string
          local_fingerprint: string
          mode: string
          request_fingerprint: string
          result_cursor: number | null
          result_fingerprint: string
          result_json: Json
          user_id: string
        }
        Insert: {
          base_cursor?: number | null
          baseline_fingerprint: string
          created_at?: string
          hosted_fingerprint: string
          idempotency_key: string
          local_fingerprint: string
          mode?: string
          request_fingerprint: string
          result_cursor?: number | null
          result_fingerprint: string
          result_json: Json
          user_id: string
        }
        Update: {
          base_cursor?: number | null
          baseline_fingerprint?: string
          created_at?: string
          hosted_fingerprint?: string
          idempotency_key?: string
          local_fingerprint?: string
          mode?: string
          request_fingerprint?: string
          result_cursor?: number | null
          result_fingerprint?: string
          result_json?: Json
          user_id?: string
        }
        Relationships: []
      }
      behavior_advisor_estimates: {
        Row: {
          alongside: boolean
          behavior_id: string
          duration_minutes: number | null
          input_hash: string
          model: string | null
          updated_at: string
          user_id: string
          where_guess: string | null
        }
        Insert: {
          alongside?: boolean
          behavior_id: string
          duration_minutes?: number | null
          input_hash: string
          model?: string | null
          updated_at?: string
          user_id: string
          where_guess?: string | null
        }
        Update: {
          alongside?: boolean
          behavior_id?: string
          duration_minutes?: number | null
          input_hash?: string
          model?: string | null
          updated_at?: string
          user_id?: string
          where_guess?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "behavior_advisor_estimates_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      behavior_configuration_events: {
        Row: {
          behavior_id: string
          changed_fields: string[]
          created_at: string
          effective_at: string
          effective_local_date: string
          event_kind: string
          id: string
          next_configuration: Json
          previous_configuration: Json | null
          reason_code: string
          recorded_at: string
          source: string
          timezone: string
          user_id: string
        }
        Insert: {
          behavior_id: string
          changed_fields: string[]
          created_at?: string
          effective_at: string
          effective_local_date: string
          event_kind: string
          id?: string
          next_configuration: Json
          previous_configuration?: Json | null
          reason_code: string
          recorded_at: string
          source: string
          timezone: string
          user_id: string
        }
        Update: {
          behavior_id?: string
          changed_fields?: string[]
          created_at?: string
          effective_at?: string
          effective_local_date?: string
          event_kind?: string
          id?: string
          next_configuration?: Json
          previous_configuration?: Json | null
          reason_code?: string
          recorded_at?: string
          source?: string
          timezone?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "behavior_configuration_events_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      behavior_definition_events: {
        Row: {
          behavior_id: string
          changed_fields: string[]
          created_at: string
          id: string
          next_description: string | null
          next_title: string
          previous_description: string | null
          previous_title: string | null
          reason: string | null
          recorded_at: string
          source: string
          updated_at: string
          user_id: string
        }
        Insert: {
          behavior_id: string
          changed_fields: string[]
          created_at?: string
          id?: string
          next_description?: string | null
          next_title: string
          previous_description?: string | null
          previous_title?: string | null
          reason?: string | null
          recorded_at: string
          source?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          behavior_id?: string
          changed_fields?: string[]
          created_at?: string
          id?: string
          next_description?: string | null
          next_title?: string
          previous_description?: string | null
          previous_title?: string | null
          reason?: string | null
          recorded_at?: string
          source?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "behavior_definition_events_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      behavior_move_preferences: {
        Row: {
          behavior_id: string
          never_suggest_add: boolean
          never_suggest_move: boolean
          updated_at: string
          user_id: string
        }
        Insert: {
          behavior_id: string
          never_suggest_add?: boolean
          never_suggest_move?: boolean
          updated_at?: string
          user_id: string
        }
        Update: {
          behavior_id?: string
          never_suggest_add?: boolean
          never_suggest_move?: boolean
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "behavior_move_preferences_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      behavior_schedule_slots: {
        Row: {
          behavior_id: string
          behavior_schedule_id: string | null
          created_at: string
          end_time: string | null
          id: string
          kind: string
          preset: string | null
          sort_order: number
          start_time: string
          updated_at: string
          user_id: string
        }
        Insert: {
          behavior_id: string
          behavior_schedule_id?: string | null
          created_at?: string
          end_time?: string | null
          id?: string
          kind: string
          preset?: string | null
          sort_order?: number
          start_time: string
          updated_at?: string
          user_id: string
        }
        Update: {
          behavior_id?: string
          behavior_schedule_id?: string | null
          created_at?: string
          end_time?: string | null
          id?: string
          kind?: string
          preset?: string | null
          sort_order?: number
          start_time?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "behavior_schedule_slots_behavior_id_fkey"
            columns: ["behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "behavior_schedule_slots_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "behavior_schedule_slots_schedule_behavior_owner_fkey"
            columns: ["user_id", "behavior_id", "behavior_schedule_id"]
            isOneToOne: false
            referencedRelation: "behavior_schedules"
            referencedColumns: ["user_id", "behavior_id", "id"]
          },
          {
            foreignKeyName: "behavior_schedule_slots_schedule_owner_fkey"
            columns: ["user_id", "behavior_schedule_id"]
            isOneToOne: false
            referencedRelation: "behavior_schedules"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      behavior_schedules: {
        Row: {
          behavior_id: string
          created_at: string
          id: string
          recurrence_rule: Json
          sort_order: number
          updated_at: string
          user_id: string
        }
        Insert: {
          behavior_id: string
          created_at?: string
          id?: string
          recurrence_rule: Json
          sort_order?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          behavior_id?: string
          created_at?: string
          id?: string
          recurrence_rule?: Json
          sort_order?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "behavior_schedules_behavior_id_fkey"
            columns: ["behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "behavior_schedules_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      behavior_source_links: {
        Row: {
          account_digest: string
          behavior_id: string
          created_at: string
          enabled: boolean
          id: string
          selector_keys: string[]
          selector_kind: string
          source: string
          updated_at: string
          user_id: string
        }
        Insert: {
          account_digest?: string
          behavior_id: string
          created_at?: string
          enabled?: boolean
          id?: string
          selector_keys?: string[]
          selector_kind: string
          source: string
          updated_at?: string
          user_id?: string
        }
        Update: {
          account_digest?: string
          behavior_id?: string
          created_at?: string
          enabled?: boolean
          id?: string
          selector_keys?: string[]
          selector_kind?: string
          source?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "behavior_source_links_behavior_fk"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      behaviorlog_import_record_mappings: {
        Row: {
          created_at: string
          external_id: string
          id: string
          import_run_id: string
          local_id: string
          record_type: string
          user_id: string
        }
        Insert: {
          created_at?: string
          external_id: string
          id?: string
          import_run_id: string
          local_id: string
          record_type: string
          user_id: string
        }
        Update: {
          created_at?: string
          external_id?: string
          id?: string
          import_run_id?: string
          local_id?: string
          record_type?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "behaviorlog_import_record_mappings_import_run_owner_fkey"
            columns: ["user_id", "import_run_id"]
            isOneToOne: false
            referencedRelation: "behaviorlog_import_runs"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      behaviorlog_import_runs: {
        Row: {
          accepted_preview_fingerprint: string | null
          accepted_preview_run_id: string | null
          bundle_fingerprint: string | null
          bundle_format: string
          completed_at: string | null
          created_at: string
          dry_run_summary: Json
          failure_message: string | null
          id: string
          import_mode: string
          manifest_sha256: string | null
          privacy_redaction_level: string | null
          producer_name: string | null
          producer_version: string | null
          schema_version: string | null
          started_at: string
          status: string
          subject_id_strategy: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          accepted_preview_fingerprint?: string | null
          accepted_preview_run_id?: string | null
          bundle_fingerprint?: string | null
          bundle_format: string
          completed_at?: string | null
          created_at?: string
          dry_run_summary?: Json
          failure_message?: string | null
          id?: string
          import_mode: string
          manifest_sha256?: string | null
          privacy_redaction_level?: string | null
          producer_name?: string | null
          producer_version?: string | null
          schema_version?: string | null
          started_at?: string
          status?: string
          subject_id_strategy?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          accepted_preview_fingerprint?: string | null
          accepted_preview_run_id?: string | null
          bundle_fingerprint?: string | null
          bundle_format?: string
          completed_at?: string | null
          created_at?: string
          dry_run_summary?: Json
          failure_message?: string | null
          id?: string
          import_mode?: string
          manifest_sha256?: string | null
          privacy_redaction_level?: string | null
          producer_name?: string | null
          producer_version?: string | null
          schema_version?: string | null
          started_at?: string
          status?: string
          subject_id_strategy?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "behaviorlog_import_runs_accepted_preview_owner_fkey"
            columns: ["user_id", "accepted_preview_run_id"]
            isOneToOne: false
            referencedRelation: "behaviorlog_import_runs"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      behaviors: {
        Row: {
          active: boolean
          alongside: boolean | null
          archive_notes: Json
          archived_at: string | null
          auto_archived_at: string | null
          browser_reminder_enabled: boolean
          category_id: string | null
          created_at: string
          current_configuration_event_id: string | null
          default_duration_minutes: number | null
          description: string | null
          email_reminder_enabled: boolean
          end_on: string | null
          end_time: string | null
          id: string
          inherit_parent_schedule: boolean
          is_opportunity: boolean
          location_text: string | null
          parent_behavior_id: string | null
          pause_back_on: string | null
          pause_from_on: string | null
          pause_from_time: string | null
          recurrence_rule: Json | null
          reminder_offset_minutes: number
          routine_schedule: Json | null
          scheduled_time: string | null
          sub_behavior_sort_order: number
          timezone: string
          title: string
          updated_at: string
          user_id: string
          where_kind: string | null
        }
        Insert: {
          active?: boolean
          alongside?: boolean | null
          archive_notes?: Json
          archived_at?: string | null
          auto_archived_at?: string | null
          browser_reminder_enabled?: boolean
          category_id?: string | null
          created_at?: string
          current_configuration_event_id?: string | null
          default_duration_minutes?: number | null
          description?: string | null
          email_reminder_enabled?: boolean
          end_on?: string | null
          end_time?: string | null
          id?: string
          inherit_parent_schedule?: boolean
          is_opportunity?: boolean
          location_text?: string | null
          parent_behavior_id?: string | null
          pause_back_on?: string | null
          pause_from_on?: string | null
          pause_from_time?: string | null
          recurrence_rule: Json | null
          reminder_offset_minutes?: number
          routine_schedule?: Json | null
          scheduled_time: string | null
          sub_behavior_sort_order?: number
          timezone?: string
          title: string
          updated_at?: string
          user_id: string
          where_kind?: string | null
        }
        Update: {
          active?: boolean
          alongside?: boolean | null
          archive_notes?: Json
          archived_at?: string | null
          auto_archived_at?: string | null
          browser_reminder_enabled?: boolean
          category_id?: string | null
          created_at?: string
          current_configuration_event_id?: string | null
          default_duration_minutes?: number | null
          description?: string | null
          email_reminder_enabled?: boolean
          end_on?: string | null
          end_time?: string | null
          id?: string
          inherit_parent_schedule?: boolean
          is_opportunity?: boolean
          location_text?: string | null
          parent_behavior_id?: string | null
          pause_back_on?: string | null
          pause_from_on?: string | null
          pause_from_time?: string | null
          recurrence_rule?: Json | null
          reminder_offset_minutes?: number
          routine_schedule?: Json | null
          scheduled_time?: string | null
          sub_behavior_sort_order?: number
          timezone?: string
          title?: string
          updated_at?: string
          user_id?: string
          where_kind?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "behaviors_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "behaviors_category_owner_fkey"
            columns: ["user_id", "category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "behaviors_current_configuration_event_owner_fkey"
            columns: ["user_id", "id", "current_configuration_event_id"]
            isOneToOne: false
            referencedRelation: "behavior_configuration_events"
            referencedColumns: ["user_id", "behavior_id", "id"]
          },
          {
            foreignKeyName: "behaviors_parent_behavior_id_fkey"
            columns: ["parent_behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "behaviors_parent_owner_fkey"
            columns: ["user_id", "parent_behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      brief_alongside_asks: {
        Row: {
          behavior_id: string
          created_at: string
          local_date: string
          user_id: string
        }
        Insert: {
          behavior_id: string
          created_at?: string
          local_date: string
          user_id: string
        }
        Update: {
          behavior_id?: string
          created_at?: string
          local_date?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "brief_alongside_asks_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      categories: {
        Row: {
          created_at: string
          description: string | null
          id: string
          name: string
          sort_order: number
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          name: string
          sort_order?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          name?: string
          sort_order?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      chat_actions: {
        Row: {
          confirmed: boolean
          conversation_id: string
          created_at: string
          id: string
          kind: string
          message_id: string
          operation: string
          outcome: Json
          undo_plan: Json | null
          undo_state: string
          undone_at: string | null
          user_id: string
        }
        Insert: {
          confirmed: boolean
          conversation_id: string
          created_at?: string
          id: string
          kind: string
          message_id: string
          operation: string
          outcome: Json
          undo_plan?: Json | null
          undo_state: string
          undone_at?: string | null
          user_id: string
        }
        Update: {
          confirmed?: boolean
          conversation_id?: string
          created_at?: string
          id?: string
          kind?: string
          message_id?: string
          operation?: string
          outcome?: Json
          undo_plan?: Json | null
          undo_state?: string
          undone_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "chat_actions_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "chat_conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_actions_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "chat_messages"
            referencedColumns: ["id"]
          },
        ]
      }
      chat_confirms: {
        Row: {
          answered_at: string | null
          confirm: Json
          conversation_id: string
          created_at: string
          expires_at: string
          id: string
          message_id: string
          state: string
          user_id: string
          writes: Json
        }
        Insert: {
          answered_at?: string | null
          confirm: Json
          conversation_id: string
          created_at?: string
          expires_at: string
          id: string
          message_id: string
          state?: string
          user_id: string
          writes: Json
        }
        Update: {
          answered_at?: string | null
          confirm?: Json
          conversation_id?: string
          created_at?: string
          expires_at?: string
          id?: string
          message_id?: string
          state?: string
          user_id?: string
          writes?: Json
        }
        Relationships: [
          {
            foreignKeyName: "chat_confirms_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "chat_conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_confirms_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "chat_messages"
            referencedColumns: ["id"]
          },
        ]
      }
      chat_conversations: {
        Row: {
          created_at: string
          id: string
          summary: string | null
          title: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          summary?: string | null
          title: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          summary?: string | null
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [

        ]
      }
      chat_messages: {
        Row: {
          agent_run_id: string | null
          stop_requested_at: string | null
          client_message_id: string | null
          conversation_id: string
          created_at: string
          id: string
          parts: Json
          reply_to: string | null
          role: string
          state: string
          user_id: string
        }
        Insert: {
          agent_run_id?: string | null
          stop_requested_at?: string | null
          client_message_id?: string | null
          conversation_id: string
          created_at?: string
          id?: string
          parts: Json
          reply_to?: string | null
          role: string
          state?: string
          user_id: string
        }
        Update: {
          agent_run_id?: string | null
          stop_requested_at?: string | null
          client_message_id?: string | null
          conversation_id?: string
          created_at?: string
          id?: string
          parts?: Json
          reply_to?: string | null
          role?: string
          state?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "chat_messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "chat_conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_messages_reply_to_fkey"
            columns: ["reply_to"]
            isOneToOne: true
            referencedRelation: "chat_messages"
            referencedColumns: ["id"]
          },
        ]
      }
      completion_place_labels: {
        Row: {
          behavior_id: string
          id: string
          label: string
          local_date: string
          recorded_at: string
          rule_version: string
          user_id: string
        }
        Insert: {
          behavior_id: string
          id: string
          label: string
          local_date: string
          recorded_at: string
          rule_version: string
          user_id: string
        }
        Update: {
          behavior_id?: string
          id?: string
          label?: string
          local_date?: string
          recorded_at?: string
          rule_version?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "completion_place_labels_behavior_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "completion_place_labels_occurrence_fkey"
            columns: ["user_id", "id"]
            isOneToOne: false
            referencedRelation: "occurrences"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "completion_place_labels_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      connector_completion_state: {
        Row: {
          backfill_complete: boolean
          backfilled_at: string | null
          check_count: number
          check_count_date: string | null
          consecutive_failures: number
          last_attempted_at: string | null
          last_reconciled_at: string | null
          last_synced_at: string | null
          last_user_activity_at: string | null
          ledger_cursor: string | null
          next_check_at: string | null
          paused_for_inactivity: boolean
          read_cursor: string | null
          source: string
          sync_priority: number
          updated_at: string
          user_id: string
        }
        Insert: {
          backfill_complete?: boolean
          backfilled_at?: string | null
          check_count?: number
          check_count_date?: string | null
          consecutive_failures?: number
          last_attempted_at?: string | null
          last_reconciled_at?: string | null
          last_synced_at?: string | null
          last_user_activity_at?: string | null
          ledger_cursor?: string | null
          next_check_at?: string | null
          paused_for_inactivity?: boolean
          read_cursor?: string | null
          source: string
          sync_priority?: number
          updated_at?: string
          user_id?: string
        }
        Update: {
          backfill_complete?: boolean
          backfilled_at?: string | null
          check_count?: number
          check_count_date?: string | null
          consecutive_failures?: number
          last_attempted_at?: string | null
          last_reconciled_at?: string | null
          last_synced_at?: string | null
          last_user_activity_at?: string | null
          ledger_cursor?: string | null
          next_check_at?: string | null
          paused_for_inactivity?: boolean
          read_cursor?: string | null
          source?: string
          sync_priority?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [

        ]
      }
      connector_connections: {
        Row: {
          account_digest: string | null
          attempt_hash: string | null
          generation: number
          provider: string
          status: string
          user_id: string
        }
        Insert: {
          account_digest?: string | null
          attempt_hash?: string | null
          generation?: number
          provider: string
          status?: string
          user_id: string
        }
        Update: {
          account_digest?: string | null
          attempt_hash?: string | null
          generation?: number
          provider?: string
          status?: string
          user_id?: string
        }
        Relationships: []
      }
      connector_preferences: {
        Row: {
          hidden_source_ids: string[]
          provider: string
          selected_source_ids: string[]
          selection_revision: number
          show_all_day: boolean
          user_id: string
          visible: boolean
        }
        Insert: {
          hidden_source_ids?: string[]
          provider: string
          selected_source_ids?: string[]
          selection_revision?: number
          show_all_day?: boolean
          user_id: string
          visible?: boolean
        }
        Update: {
          hidden_source_ids?: string[]
          provider?: string
          selected_source_ids?: string[]
          selection_revision?: number
          show_all_day?: boolean
          user_id?: string
          visible?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "connector_preferences_user_id_provider_fkey"
            columns: ["user_id", "provider"]
            isOneToOne: true
            referencedRelation: "connector_connections"
            referencedColumns: ["user_id", "provider"]
          },
        ]
      }
      daily_calendar_load: {
        Row: {
          busy_minutes: number
          connection_generation: number
          earliest_start_minute: number | null
          event_count: number
          has_all_day_busy: boolean
          latest_end_minute: number | null
          local_date: string
          source: string
          synced_at: string
          user_id: string
        }
        Insert: {
          busy_minutes: number
          connection_generation: number
          earliest_start_minute?: number | null
          event_count: number
          has_all_day_busy?: boolean
          latest_end_minute?: number | null
          local_date: string
          source: string
          synced_at?: string
          user_id?: string
        }
        Update: {
          busy_minutes?: number
          connection_generation?: number
          earliest_start_minute?: number | null
          event_count?: number
          has_all_day_busy?: boolean
          latest_end_minute?: number | null
          local_date?: string
          source?: string
          synced_at?: string
          user_id?: string
        }
        Relationships: []
      }
      day_notes: {
        Row: {
          created_at: string
          id: string
          local_date: string
          note: string | null
          revision: number
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          local_date: string
          note?: string | null
          revision?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          local_date?: string
          note?: string | null
          revision?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "day_notes_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      google_calendar_agent_connections: {
        Row: {
          attempt_hash: string | null
          generation: number
          google_subject: string
          oauth_client_id: string | null
          status: string
          user_id: string
        }
        Insert: {
          attempt_hash?: string | null
          generation?: number
          google_subject: string
          oauth_client_id?: string | null
          status?: string
          user_id: string
        }
        Update: {
          attempt_hash?: string | null
          generation?: number
          google_subject?: string
          oauth_client_id?: string | null
          status?: string
          user_id?: string
        }
        Relationships: []
      }
      google_calendar_agent_preferences: {
        Row: {
          hidden_calendar_ids: string[]
          selected_calendar_ids: string[]
          selection_revision: number
          show_all_day: boolean
          user_id: string
          visible: boolean
        }
        Insert: {
          hidden_calendar_ids?: string[]
          selected_calendar_ids?: string[]
          selection_revision?: number
          show_all_day?: boolean
          user_id: string
          visible?: boolean
        }
        Update: {
          hidden_calendar_ids?: string[]
          selected_calendar_ids?: string[]
          selection_revision?: number
          show_all_day?: boolean
          user_id?: string
          visible?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "google_calendar_agent_preferences_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "google_calendar_agent_connections"
            referencedColumns: ["user_id"]
          },
        ]
      }
      google_calendar_connections: {
        Row: {
          attempt_hash: string | null
          generation: number
          google_subject: string
          status: string
          user_id: string
        }
        Insert: {
          attempt_hash?: string | null
          generation?: number
          google_subject: string
          status?: string
          user_id: string
        }
        Update: {
          attempt_hash?: string | null
          generation?: number
          google_subject?: string
          status?: string
          user_id?: string
        }
        Relationships: []
      }
      google_calendar_preferences: {
        Row: {
          hidden_calendar_ids: string[]
          selected_calendar_ids: string[]
          selection_revision: number
          show_all_day: boolean
          user_id: string
          visible: boolean
        }
        Insert: {
          hidden_calendar_ids?: string[]
          selected_calendar_ids?: string[]
          selection_revision?: number
          show_all_day?: boolean
          user_id: string
          visible?: boolean
        }
        Update: {
          hidden_calendar_ids?: string[]
          selected_calendar_ids?: string[]
          selection_revision?: number
          show_all_day?: boolean
          user_id?: string
          visible?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "google_calendar_preferences_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "google_calendar_connections"
            referencedColumns: ["user_id"]
          },
        ]
      }
      imported_interventions: {
        Row: {
          behavior_external_id: string
          behavior_id: string | null
          channel: string
          created_at: string
          delivery_status: string
          external_id: string
          failure_reason: string | null
          id: string
          import_run_id: string
          intervention_type: string | null
          metadata: Json
          occurrence_external_id: string
          occurrence_id: string | null
          redacted_sensitivity_indicators: Json
          scheduled_send_at: string
          sent_at: string | null
          source_capture_method: string
          source_confidence: string
          source_original_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          behavior_external_id: string
          behavior_id?: string | null
          channel: string
          created_at?: string
          delivery_status: string
          external_id: string
          failure_reason?: string | null
          id?: string
          import_run_id: string
          intervention_type?: string | null
          metadata?: Json
          occurrence_external_id: string
          occurrence_id?: string | null
          redacted_sensitivity_indicators?: Json
          scheduled_send_at: string
          sent_at?: string | null
          source_capture_method?: string
          source_confidence?: string
          source_original_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          behavior_external_id?: string
          behavior_id?: string | null
          channel?: string
          created_at?: string
          delivery_status?: string
          external_id?: string
          failure_reason?: string | null
          id?: string
          import_run_id?: string
          intervention_type?: string | null
          metadata?: Json
          occurrence_external_id?: string
          occurrence_id?: string | null
          redacted_sensitivity_indicators?: Json
          scheduled_send_at?: string
          sent_at?: string | null
          source_capture_method?: string
          source_confidence?: string
          source_original_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "imported_interventions_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "imported_interventions_import_run_owner_fkey"
            columns: ["user_id", "import_run_id"]
            isOneToOne: false
            referencedRelation: "behaviorlog_import_runs"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "imported_interventions_occurrence_owner_fkey"
            columns: ["user_id", "occurrence_id"]
            isOneToOne: false
            referencedRelation: "occurrences"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      imported_notes: {
        Row: {
          body_markdown: string
          created_at: string
          external_id: string
          id: string
          import_run_id: string
          imported_created_at: string
          imported_updated_at: string | null
          metadata: Json
          note_role: string
          sensitivity: string | null
          source_capture_method: string
          source_confidence: string
          source_original_id: string | null
          target_external_id: string
          target_local_id: string | null
          target_type: string
          updated_at: string
          user_id: string
        }
        Insert: {
          body_markdown: string
          created_at?: string
          external_id: string
          id?: string
          import_run_id: string
          imported_created_at: string
          imported_updated_at?: string | null
          metadata?: Json
          note_role: string
          sensitivity?: string | null
          source_capture_method: string
          source_confidence: string
          source_original_id?: string | null
          target_external_id: string
          target_local_id?: string | null
          target_type: string
          updated_at?: string
          user_id: string
        }
        Update: {
          body_markdown?: string
          created_at?: string
          external_id?: string
          id?: string
          import_run_id?: string
          imported_created_at?: string
          imported_updated_at?: string | null
          metadata?: Json
          note_role?: string
          sensitivity?: string | null
          source_capture_method?: string
          source_confidence?: string
          source_original_id?: string | null
          target_external_id?: string
          target_local_id?: string | null
          target_type?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "imported_notes_import_run_owner_fkey"
            columns: ["user_id", "import_run_id"]
            isOneToOne: false
            referencedRelation: "behaviorlog_import_runs"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      launch_rate_limits: {
        Row: {
          action: string
          attempt_count: number
          updated_at: string
          user_id: string
          window_started_at: string
        }
        Insert: {
          action: string
          attempt_count: number
          updated_at?: string
          user_id: string
          window_started_at: string
        }
        Update: {
          action?: string
          attempt_count?: number
          updated_at?: string
          user_id?: string
          window_started_at?: string
        }
        Relationships: []
      }
      move_conflicts: {
        Row: {
          behavior_id: string
          conflicting_occurrence_id: string | null
          created_at: string
          detected_at: string
          id: string
          local_date: string
          move_id: string
          occurrence_id: string
          resolved_at: string | null
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          behavior_id: string
          conflicting_occurrence_id?: string | null
          created_at?: string
          detected_at?: string
          id?: string
          local_date: string
          move_id: string
          occurrence_id: string
          resolved_at?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          behavior_id?: string
          conflicting_occurrence_id?: string | null
          created_at?: string
          detected_at?: string
          id?: string
          local_date?: string
          move_id?: string
          occurrence_id?: string
          resolved_at?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "move_conflicts_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "move_conflicts_move_owner_fkey"
            columns: ["user_id", "move_id"]
            isOneToOne: false
            referencedRelation: "occurrence_moves"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      move_proposal_answers: {
        Row: {
          batch_id: string | null
          behavior_id: string
          created_at: string
          id: string
          idempotency_key: string
          kind: string
          local_date: string
          move_id: string | null
          occurrence_id: string
          outcome: string
          proposal_id: string
          refusal_reason: string | null
          source: string
          user_id: string
        }
        Insert: {
          batch_id?: string | null
          behavior_id: string
          created_at?: string
          id?: string
          idempotency_key: string
          kind: string
          local_date: string
          move_id?: string | null
          occurrence_id: string
          outcome: string
          proposal_id: string
          refusal_reason?: string | null
          source: string
          user_id: string
        }
        Update: {
          batch_id?: string | null
          behavior_id?: string
          created_at?: string
          id?: string
          idempotency_key?: string
          kind?: string
          local_date?: string
          move_id?: string | null
          occurrence_id?: string
          outcome?: string
          proposal_id?: string
          refusal_reason?: string | null
          source?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "move_proposal_answers_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "move_proposal_answers_proposal_owner_fkey"
            columns: ["user_id", "proposal_id"]
            isOneToOne: false
            referencedRelation: "move_proposals"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      move_proposals: {
        Row: {
          agent_run_id: string | null
          behavior_id: string
          created_at: string
          expected_revision: string
          id: string
          line: Json
          local_date: string
          move_id: string | null
          occurrence_id: string
          option_refs: Json
          proposed_end_at: string
          proposed_start_at: string
          reason: string | null
          replaces_proposal_id: string | null
          source: string
          status: string
          status_changed_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          agent_run_id?: string | null
          behavior_id: string
          created_at?: string
          expected_revision: string
          id?: string
          line?: Json
          local_date: string
          move_id?: string | null
          occurrence_id: string
          option_refs?: Json
          proposed_end_at: string
          proposed_start_at: string
          reason?: string | null
          replaces_proposal_id?: string | null
          source: string
          status?: string
          status_changed_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          agent_run_id?: string | null
          behavior_id?: string
          created_at?: string
          expected_revision?: string
          id?: string
          line?: Json
          local_date?: string
          move_id?: string | null
          occurrence_id?: string
          option_refs?: Json
          proposed_end_at?: string
          proposed_start_at?: string
          reason?: string | null
          replaces_proposal_id?: string | null
          source?: string
          status?: string
          status_changed_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "move_proposals_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "move_proposals_move_owner_fkey"
            columns: ["user_id", "move_id"]
            isOneToOne: false
            referencedRelation: "occurrence_moves"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "move_proposals_replaces_owner_fkey"
            columns: ["user_id", "replaces_proposal_id"]
            isOneToOne: false
            referencedRelation: "move_proposals"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      note_shortcut_states: {
        Row: {
          behavior_id: string | null
          enabled: boolean
          entries: Json
          excluded_occurrence_ids: Json
          id: string
          revision: number
          updated_at: string
          user_id: string
        }
        Insert: {
          behavior_id?: string | null
          enabled?: boolean
          entries?: Json
          excluded_occurrence_ids?: Json
          id: string
          revision?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          behavior_id?: string | null
          enabled?: boolean
          entries?: Json
          excluded_occurrence_ids?: Json
          id?: string
          revision?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "note_shortcut_states_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      occurrence_move_reasons: {
        Row: {
          created_at: string
          move_id: string
          person_reason: string
          user_id: string
        }
        Insert: {
          created_at?: string
          move_id: string
          person_reason: string
          user_id: string
        }
        Update: {
          created_at?: string
          move_id?: string
          person_reason?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "occurrence_move_reasons_move_owner_fkey"
            columns: ["user_id", "move_id"]
            isOneToOne: false
            referencedRelation: "occurrence_moves"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      occurrence_moves: {
        Row: {
          behavior_id: string
          chain_position: number
          chain_root_id: string
          client_ref: string | null
          created_at: string
          duration_source: string
          from_end_at: string
          from_planned: boolean
          from_start_at: string
          id: string
          idempotency_key: string | null
          kind: string
          local_date: string
          occurrence_id: string
          proposal_id: string | null
          reason: string | null
          request_hash: string | null
          revises_move_id: string | null
          source: string
          timezone: string
          to_end_at: string
          to_planned: boolean
          to_start_at: string
          user_id: string
          weekday: number
        }
        Insert: {
          behavior_id: string
          chain_position: number
          chain_root_id: string
          client_ref?: string | null
          created_at?: string
          duration_source: string
          from_end_at: string
          from_planned: boolean
          from_start_at: string
          id?: string
          idempotency_key?: string | null
          kind: string
          local_date: string
          occurrence_id: string
          proposal_id?: string | null
          reason?: string | null
          request_hash?: string | null
          revises_move_id?: string | null
          source: string
          timezone: string
          to_end_at: string
          to_planned?: boolean
          to_start_at: string
          user_id: string
          weekday: number
        }
        Update: {
          behavior_id?: string
          chain_position?: number
          chain_root_id?: string
          client_ref?: string | null
          created_at?: string
          duration_source?: string
          from_end_at?: string
          from_planned?: boolean
          from_start_at?: string
          id?: string
          idempotency_key?: string | null
          kind?: string
          local_date?: string
          occurrence_id?: string
          proposal_id?: string | null
          reason?: string | null
          request_hash?: string | null
          revises_move_id?: string | null
          source?: string
          timezone?: string
          to_end_at?: string
          to_planned?: boolean
          to_start_at?: string
          user_id?: string
          weekday?: number
        }
        Relationships: [
          {
            foreignKeyName: "occurrence_moves_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "occurrence_moves_chain_root_owner_fkey"
            columns: ["user_id", "chain_root_id"]
            isOneToOne: false
            referencedRelation: "occurrence_moves"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "occurrence_moves_revises_owner_fkey"
            columns: ["user_id", "revises_move_id"]
            isOneToOne: false
            referencedRelation: "occurrence_moves"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      occurrence_source_matches: {
        Row: {
          activity_end_at: string
          activity_ref: string
          activity_revision: string | null
          activity_start_at: string
          applied_event_id: string | null
          behavior_id: string
          created_at: string
          id: string
          link_id: string | null
          occurrence_id: string
          reverted_event_id: string | null
          role: string
          scheduled_end_at: string | null
          scheduled_start_at: string
          source: string
          state: string
          updated_at: string
          user_id: string
        }
        Insert: {
          activity_end_at: string
          activity_ref: string
          activity_revision?: string | null
          activity_start_at: string
          applied_event_id?: string | null
          behavior_id: string
          created_at?: string
          id?: string
          link_id?: string | null
          occurrence_id: string
          reverted_event_id?: string | null
          role: string
          scheduled_end_at?: string | null
          scheduled_start_at: string
          source: string
          state?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          activity_end_at?: string
          activity_ref?: string
          activity_revision?: string | null
          activity_start_at?: string
          applied_event_id?: string | null
          behavior_id?: string
          created_at?: string
          id?: string
          link_id?: string | null
          occurrence_id?: string
          reverted_event_id?: string | null
          role?: string
          scheduled_end_at?: string | null
          scheduled_start_at?: string
          source?: string
          state?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "occurrence_source_matches_occurrence_fk"
            columns: ["user_id", "occurrence_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "occurrences"
            referencedColumns: ["user_id", "id", "behavior_id"]
          },
          {
            foreignKeyName: "occurrence_source_matches_link_fk"
            columns: ["user_id", "link_id"]
            isOneToOne: false
            referencedRelation: "behavior_source_links"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      occurrence_status_events: {
        Row: {
          behavior_id: string
          created_at: string
          effective_at: string | null
          id: string
          local_date: string
          occurrence_id: string
          previous_status: string | null
          reason_code: string | null
          recorded_at: string
          revises_event_id: string | null
          source_capture_method: string
          source_confidence: string
          status: string
          status_semantics: string
          timezone: string
          updated_at: string
          user_id: string
        }
        Insert: {
          behavior_id: string
          created_at?: string
          effective_at?: string | null
          id?: string
          local_date: string
          occurrence_id: string
          previous_status?: string | null
          reason_code?: string | null
          recorded_at: string
          revises_event_id?: string | null
          source_capture_method?: string
          source_confidence?: string
          status: string
          status_semantics: string
          timezone?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          behavior_id?: string
          created_at?: string
          effective_at?: string | null
          id?: string
          local_date?: string
          occurrence_id?: string
          previous_status?: string | null
          reason_code?: string | null
          recorded_at?: string
          revises_event_id?: string | null
          source_capture_method?: string
          source_confidence?: string
          status?: string
          status_semantics?: string
          timezone?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "occurrence_status_events_occurrence_owner_fkey"
            columns: ["user_id", "occurrence_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "occurrences"
            referencedColumns: ["user_id", "id", "behavior_id"]
          },
          {
            foreignKeyName: "occurrence_status_events_revises_event_owner_fkey"
            columns: ["user_id", "revises_event_id"]
            isOneToOne: false
            referencedRelation: "occurrence_status_events"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      occurrence_sync_state: {
        Row: {
          created_at: string
          last_successful_sync_at: string | null
          last_sync_behavior_count: number
          last_sync_created_count: number
          last_sync_deleted_count: number
          last_sync_updated_count: number
          last_synced_local_date: string | null
          stale: boolean
          stale_reason: string | null
          state_version: number
          synced_through_local_date: string | null
          timezone: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          last_successful_sync_at?: string | null
          last_sync_behavior_count?: number
          last_sync_created_count?: number
          last_sync_deleted_count?: number
          last_sync_updated_count?: number
          last_synced_local_date?: string | null
          stale?: boolean
          stale_reason?: string | null
          state_version?: number
          synced_through_local_date?: string | null
          timezone?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          last_successful_sync_at?: string | null
          last_sync_behavior_count?: number
          last_sync_created_count?: number
          last_sync_deleted_count?: number
          last_sync_updated_count?: number
          last_synced_local_date?: string | null
          stale?: boolean
          stale_reason?: string | null
          state_version?: number
          synced_through_local_date?: string | null
          timezone?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      occurrence_time_sessions: {
        Row: {
          behavior_id: string
          created_at: string
          id: string
          occurrence_id: string
          started_at: string
          stopped_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          behavior_id: string
          created_at?: string
          id?: string
          occurrence_id: string
          started_at: string
          stopped_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          behavior_id?: string
          created_at?: string
          id?: string
          occurrence_id?: string
          started_at?: string
          stopped_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "occurrence_time_sessions_occurrence_owner_fkey"
            columns: ["user_id", "occurrence_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "occurrences"
            referencedColumns: ["user_id", "id", "behavior_id"]
          },
        ]
      }
      occurrences: {
        Row: {
          added_by: string | null
          behavior_configuration_event_id: string | null
          behavior_id: string
          behavior_schedule_slot_id: string | null
          completed_at: string | null
          created_at: string
          effective_end_at: string | null
          effective_start_at: string | null
          id: string
          local_date: string
          note: string | null
          origin: string
          schedule_end_time: string | null
          schedule_kind: string
          schedule_preset: string | null
          schedule_range_identity: number | null
          schedule_start_time: string
          scheduled_for: string
          status: string
          status_marked_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          added_by?: string | null
          behavior_configuration_event_id?: string | null
          behavior_id: string
          behavior_schedule_slot_id?: string | null
          completed_at?: string | null
          created_at?: string
          effective_end_at?: string | null
          effective_start_at?: string | null
          id?: string
          local_date: string
          note?: string | null
          origin?: string
          schedule_end_time?: string | null
          schedule_kind?: string
          schedule_preset?: string | null
          schedule_range_identity?: number | null
          schedule_start_time: string
          scheduled_for: string
          status?: string
          status_marked_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          added_by?: string | null
          behavior_configuration_event_id?: string | null
          behavior_id?: string
          behavior_schedule_slot_id?: string | null
          completed_at?: string | null
          created_at?: string
          effective_end_at?: string | null
          effective_start_at?: string | null
          id?: string
          local_date?: string
          note?: string | null
          origin?: string
          schedule_end_time?: string | null
          schedule_kind?: string
          schedule_preset?: string | null
          schedule_range_identity?: number | null
          schedule_start_time?: string
          scheduled_for?: string
          status?: string
          status_marked_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "occurrences_behavior_id_fkey"
            columns: ["behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "occurrences_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "occurrences_configuration_event_owner_fkey"
            columns: [
              "user_id",
              "behavior_id",
              "behavior_configuration_event_id",
            ]
            isOneToOne: false
            referencedRelation: "behavior_configuration_events"
            referencedColumns: ["user_id", "behavior_id", "id"]
          },
          {
            foreignKeyName: "occurrences_schedule_slot_owner_fkey"
            columns: ["user_id", "behavior_schedule_slot_id"]
            isOneToOne: false
            referencedRelation: "behavior_schedule_slots"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      opportunity_proposal_answers: {
        Row: {
          behavior_id: string
          created_at: string
          id: string
          idempotency_key: string
          kind: string
          local_date: string
          occurrence_id: string | null
          outcome: string
          proposal_id: string
          refusal_reason: string | null
          source: string
          user_id: string
        }
        Insert: {
          behavior_id: string
          created_at?: string
          id?: string
          idempotency_key: string
          kind: string
          local_date: string
          occurrence_id?: string | null
          outcome: string
          proposal_id: string
          refusal_reason?: string | null
          source: string
          user_id: string
        }
        Update: {
          behavior_id?: string
          created_at?: string
          id?: string
          idempotency_key?: string
          kind?: string
          local_date?: string
          occurrence_id?: string | null
          outcome?: string
          proposal_id?: string
          refusal_reason?: string | null
          source?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "opportunity_proposal_answers_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "opportunity_proposal_answers_proposal_owner_fkey"
            columns: ["user_id", "proposal_id"]
            isOneToOne: false
            referencedRelation: "opportunity_proposals"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      opportunity_proposals: {
        Row: {
          agent_run_id: string | null
          behavior_id: string
          created_at: string
          id: string
          line: Json
          local_date: string
          occurrence_id: string | null
          proposed_end_at: string
          proposed_start_at: string
          reason: string | null
          replaces_proposal_id: string | null
          source: string
          status: string
          status_changed_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          agent_run_id?: string | null
          behavior_id: string
          created_at?: string
          id?: string
          line?: Json
          local_date: string
          occurrence_id?: string | null
          proposed_end_at: string
          proposed_start_at: string
          reason?: string | null
          replaces_proposal_id?: string | null
          source?: string
          status?: string
          status_changed_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          agent_run_id?: string | null
          behavior_id?: string
          created_at?: string
          id?: string
          line?: Json
          local_date?: string
          occurrence_id?: string | null
          proposed_end_at?: string
          proposed_start_at?: string
          reason?: string | null
          replaces_proposal_id?: string | null
          source?: string
          status?: string
          status_changed_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "opportunity_proposals_behavior_owner_fkey"
            columns: ["user_id", "behavior_id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "opportunity_proposals_replaces_owner_fkey"
            columns: ["user_id", "replaces_proposal_id"]
            isOneToOne: false
            referencedRelation: "opportunity_proposals"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      periods: {
        Row: {
          created_at: string
          end_on: string | null
          id: string
          label: string
          note: string | null
          revision: number
          start_on: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          end_on?: string | null
          id?: string
          label: string
          note?: string | null
          revision?: number
          start_on: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          end_on?: string | null
          id?: string
          label?: string
          note?: string | null
          revision?: number
          start_on?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "periods_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      place_label_settings: {
        Row: {
          enabled: boolean
          enabled_at: string | null
          id: string
          marker_prompt_dismissed_at: string | null
          retention: string
          updated_at: string
          user_id: string
        }
        Insert: {
          enabled?: boolean
          enabled_at?: string | null
          id?: string
          marker_prompt_dismissed_at?: string | null
          retention?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          enabled?: boolean
          enabled_at?: string | null
          id?: string
          marker_prompt_dismissed_at?: string | null
          retention?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "place_label_settings_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      place_markers: {
        Row: {
          accuracy_meters: number
          id: string
          latitude_e6: number
          longitude_e6: number
          place_key: string
          recorded_at: string
          rule_version: string
          user_id: string
        }
        Insert: {
          accuracy_meters: number
          id: string
          latitude_e6: number
          longitude_e6: number
          place_key: string
          recorded_at: string
          rule_version: string
          user_id: string
        }
        Update: {
          accuracy_meters?: number
          id?: string
          latitude_e6?: number
          longitude_e6?: number
          place_key?: string
          recorded_at?: string
          rule_version?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "place_markers_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string
          display_name: string | null
          email: string
          id: string
          timezone: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          display_name?: string | null
          email: string
          id: string
          timezone?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          display_name?: string | null
          email?: string
          id?: string
          timezone?: string
          updated_at?: string
        }
        Relationships: []
      }
      push_subscriptions: {
        Row: {
          active: boolean
          auth: string
          created_at: string
          endpoint: string
          id: string
          p256dh: string
          updated_at: string
          user_agent: string | null
          user_id: string
        }
        Insert: {
          active?: boolean
          auth: string
          created_at?: string
          endpoint: string
          id?: string
          p256dh: string
          updated_at?: string
          user_agent?: string | null
          user_id: string
        }
        Update: {
          active?: boolean
          auth?: string
          created_at?: string
          endpoint?: string
          id?: string
          p256dh?: string
          updated_at?: string
          user_agent?: string | null
          user_id?: string
        }
        Relationships: []
      }
      recorded_activities: {
        Row: {
          account_digest: string
          activity_ref: string
          connection_generation: number
          duration_seconds: number
          end_at: string
          id: string
          kind: string
          local_start_date: string
          provider_updated_at: string | null
          selector_digest: string | null
          source: string
          start_at: string
          state: string
          synced_at: string
          user_id: string
        }
        Insert: {
          account_digest: string
          activity_ref: string
          connection_generation: number
          duration_seconds: number
          end_at: string
          id?: string
          kind: string
          local_start_date: string
          provider_updated_at?: string | null
          selector_digest?: string | null
          source: string
          start_at: string
          state?: string
          synced_at?: string
          user_id?: string
        }
        Update: {
          account_digest?: string
          activity_ref?: string
          connection_generation?: number
          duration_seconds?: number
          end_at?: string
          id?: string
          kind?: string
          local_start_date?: string
          provider_updated_at?: string | null
          selector_digest?: string | null
          source?: string
          start_at?: string
          state?: string
          synced_at?: string
          user_id?: string
        }
        Relationships: []
      }
      reminder_deliveries: {
        Row: {
          channel: string
          created_at: string
          error: string | null
          id: string
          import_run_id: string | null
          imported_intervention_id: string | null
          occurrence_id: string
          processing_started_at: string | null
          scheduled_send_at: string
          sent_at: string | null
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          channel: string
          created_at?: string
          error?: string | null
          id?: string
          import_run_id?: string | null
          imported_intervention_id?: string | null
          occurrence_id: string
          processing_started_at?: string | null
          scheduled_send_at: string
          sent_at?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          channel?: string
          created_at?: string
          error?: string | null
          id?: string
          import_run_id?: string | null
          imported_intervention_id?: string | null
          occurrence_id?: string
          processing_started_at?: string | null
          scheduled_send_at?: string
          sent_at?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reminder_deliveries_import_run_owner_fkey"
            columns: ["user_id", "import_run_id"]
            isOneToOne: false
            referencedRelation: "behaviorlog_import_runs"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "reminder_deliveries_imported_intervention_owner_fkey"
            columns: ["user_id", "imported_intervention_id"]
            isOneToOne: false
            referencedRelation: "imported_interventions"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "reminder_deliveries_occurrence_id_fkey"
            columns: ["occurrence_id"]
            isOneToOne: false
            referencedRelation: "occurrences"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reminder_deliveries_occurrence_owner_fkey"
            columns: ["user_id", "occurrence_id"]
            isOneToOne: false
            referencedRelation: "occurrences"
            referencedColumns: ["user_id", "id"]
          },
        ]
      }
      travel_leave_reminder_settings: {
        Row: {
          created_at: string
          enabled: boolean
          enabled_at: string | null
          next_check_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          enabled_at?: string | null
          next_check_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          enabled_at?: string | null
          next_check_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      travel_leave_reminders: {
        Row: {
          created_at: string
          error: string | null
          id: string
          local_date: string
          next_check_at: string | null
          planned_preparation_minutes: number | null
          processing_started_at: string | null
          route_count: number
          sent_at: string | null
          status: string
          trip_digest: string
          update_sent_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          error?: string | null
          id?: string
          local_date: string
          next_check_at?: string | null
          planned_preparation_minutes?: number | null
          processing_started_at?: string | null
          route_count?: number
          sent_at?: string | null
          status?: string
          trip_digest: string
          update_sent_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          error?: string | null
          id?: string
          local_date?: string
          next_check_at?: string | null
          planned_preparation_minutes?: number | null
          processing_started_at?: string | null
          route_count?: number
          sent_at?: string | null
          status?: string
          trip_digest?: string
          update_sent_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      travel_place_cache: {
        Row: {
          looked_up_at: string
          outcome: string
          place_id: string | null
          text_key: string
          user_id: string
        }
        Insert: {
          looked_up_at: string
          outcome: string
          place_id?: string | null
          text_key: string
          user_id: string
        }
        Update: {
          looked_up_at?: string
          outcome?: string
          place_id?: string | null
          text_key?: string
          user_id?: string
        }
        Relationships: []
      }
      travel_route_global_quota: {
        Row: {
          attempt_count: number
          updated_at: string
          utc_date: string
        }
        Insert: {
          attempt_count: number
          updated_at?: string
          utc_date: string
        }
        Update: {
          attempt_count?: number
          updated_at?: string
          utc_date?: string
        }
        Relationships: []
      }
      travel_route_owner_quota: {
        Row: {
          attempt_count: number
          local_date: string
          updated_at: string
          user_id: string
        }
        Insert: {
          attempt_count: number
          local_date: string
          updated_at?: string
          user_id: string
        }
        Update: {
          attempt_count?: number
          local_date?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      travel_settings: {
        Row: {
          arrival_buffer_minutes: number | null
          base_location_text: string | null
          created_at: string
          enabled: boolean
          habits_updated_at: string | null
          leave_feedback: Json
          mode: string | null
          navigation_preference: string | null
          onboarding_completed_at: string | null
          place_modes: Json
          preparation_changed_at: string | null
          preparation_minutes: number | null
          routing_consent_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          arrival_buffer_minutes?: number | null
          base_location_text?: string | null
          created_at?: string
          enabled?: boolean
          habits_updated_at?: string | null
          leave_feedback?: Json
          mode?: string | null
          navigation_preference?: string | null
          onboarding_completed_at?: string | null
          place_modes?: Json
          preparation_changed_at?: string | null
          preparation_minutes?: number | null
          routing_consent_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          arrival_buffer_minutes?: number | null
          base_location_text?: string | null
          created_at?: string
          enabled?: boolean
          habits_updated_at?: string | null
          leave_feedback?: Json
          mode?: string | null
          navigation_preference?: string | null
          onboarding_completed_at?: string | null
          place_modes?: Json
          preparation_changed_at?: string | null
          preparation_minutes?: number | null
          routing_consent_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "travel_settings_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      travel_spend_global_day: {
        Row: {
          reserved_microdollars: number
          updated_at: string
          utc_date: string
        }
        Insert: {
          reserved_microdollars?: number
          updated_at?: string
          utc_date: string
        }
        Update: {
          reserved_microdollars?: number
          updated_at?: string
          utc_date?: string
        }
        Relationships: []
      }
      travel_spend_owner_month: {
        Row: {
          local_month: string
          reserved_microdollars: number
          updated_at: string
          user_id: string
        }
        Insert: {
          local_month: string
          reserved_microdollars?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          local_month?: string
          reserved_microdollars?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      where_suggestion_dismissals: {
        Row: {
          dismissed_at: string
          id: string
          rule_version: string
          suggestion: string
          user_id: string
        }
        Insert: {
          dismissed_at: string
          id: string
          rule_version: string
          suggestion: string
          user_id: string
        }
        Update: {
          dismissed_at?: string
          id?: string
          rule_version?: string
          suggestion?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "where_suggestion_dismissals_behavior_fkey"
            columns: ["user_id", "id"]
            isOneToOne: false
            referencedRelation: "behaviors"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "where_suggestion_dismissals_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      acquire_advisor_day_context_read: {
        Args: { p_client_id: string }
        Returns: {
          lease_token: string
          retry_after_seconds: number
        }[]
      }
      agent_ensure_grant: {
        Args: never
        Returns: {
          client_id: string
          client_label: string
          grant_id: string
          scopes: string[]
        }[]
      }
      agent_run_finish: {
        Args: {
          p_cached_input_tokens: number
          p_error_code: string
          p_error_reason: string
          p_input_hash: string
          p_input_tokens: number
          p_linked_proposal_ids?: string[]
          p_model_calls: number
          p_outcome: string
          p_output_tokens: number
          p_reasoning_tokens: number
          p_run_id: string
          p_tool_calls?: string[]
        }
        Returns: boolean
      }
      add_opportunity_occurrence: {
        Args: {
          mark_completed?: boolean
          planned_added_by?: string
          planned_end_time?: string
          planned_local_date: string
          planned_occurrence_id?: string
          planned_preset?: string
          planned_start_time: string
          target_behavior_id: string
        }
        Returns: Json
      }
      advisor_next_tip: {
        Args: { p_spacing_minutes?: number }
        Returns: Json
      }
      advisor_react_tip: {
        Args: { p_reaction: string; p_tip_id: string }
        Returns: Json
      }
      advisor_read_pairing_evidence: {
        Args: { p_local_date: string }
        Returns: Json
      }
      advisor_recent_tips: {
        Args: { p_days?: number; p_limit?: number }
        Returns: Json
      }
      agent_run_start: {
        Args: { p_model: string; p_prompt_version: string; p_trigger: string }
        Returns: {
          local_date: string
          run_id: string
          timezone: string
        }[]
      }
      agent_run_store_content: {
        Args: {
          p_body: Json
          p_calendar_derived: boolean
          p_kind: string
          p_run_id: string
          p_seq: number
        }
        Returns: boolean
      }
      answer_move_proposal: {
        Args: {
          p_batch_id?: string
          p_idempotency_key: string
          p_kind: string
          p_move_id?: string
          p_outcome: string
          p_proposal_id: string
          p_refusal_reason?: string
        }
        Returns: Json
      }
      answer_behavior_change_proposal: {
        Args: {
          p_answer: string
          p_check_in_date?: string
          p_proposal_id: string
          p_today: string
        }
        Returns: Json
      }
      answer_opportunity_proposal: {
        Args: {
          p_idempotency_key: string
          p_kind: string
          p_occurrence_id?: string
          p_outcome: string
          p_proposal_id: string
          p_refusal_reason?: string
        }
        Returns: Json
      }
      apple_sign_in_forget_subject_tokens: {
        Args: { apple_subject_digest: string }
        Returns: number
      }
      apple_sign_in_forget_token: {
        Args: { apple_subject_digest: string; owner_id: string }
        Returns: undefined
      }
      apple_sign_in_keep_token: {
        Args: {
          apple_subject_digest: string
          owner_id: string
          token_ciphertext: string
        }
        Returns: undefined
      }
      apple_sign_in_read_tokens: {
        Args: { owner_id: string }
        Returns: {
          sealed_refresh_token: string
          subject_digest: string
        }[]
      }
      apple_sign_in_receive_notification: {
        Args: {
          apple_subject_digest: string
          notification_jti_digest: string
          notification_type: string
        }
        Returns: {
          forgotten_count: number
          replayed: boolean
        }[]
      }
      apply_account_sync_plan: { Args: { sync_payload: Json }; Returns: Json }
      apply_behaviorlog_import: {
        Args: { import_payload: Json }
        Returns: Json
      }
      apply_behaviorlog_restore: {
        Args: { restore_payload: Json }
        Returns: Json
      }
      apply_behaviorlog_restore_product_writes: {
        Args: { restore_payload: Json }
        Returns: Json
      }
      apply_behaviorlog_restore_with_configuration_events: {
        Args: { restore_payload: Json }
        Returns: Json
      }
      apply_connector_completion: {
        Args: {
          p_activity_end_at: string
          p_activity_ref: string
          p_activity_revision: string | null
          p_activity_start_at: string
          p_expected_latest_event_id: string | null
          p_link_id: string
          p_occurrence_id: string
          p_recorded_at: string
        }
        Returns: Json
      }
      apply_occurrence_generation_plan: {
        Args: {
          expected_configuration_event_id: string
          occurrence_deletes: Json
          occurrence_inserts: Json
          occurrence_updates: Json
          plan_now: string
          target_behavior_id: string
          target_user_id: string
        }
        Returns: Json
      }
      apply_parent_slot_status_transition: {
        Args: { target_parent_behavior_id: string; transitions: Json }
        Returns: Json
      }
      apply_occurrence_status_transition: {
        Args: {
          expected_latest_event_id: string
          expected_status: string
          planned_cancel_pending_reminders: boolean
          planned_completed_at: string
          planned_event_effective_at: string
          planned_event_recorded_at: string
          planned_event_semantics: string
          planned_event_source_capture_method: string
          planned_event_source_confidence: string
          planned_status: string
          planned_status_marked_at: string
          target_occurrence_id: string
        }
        Returns: Json
      }
      attach_source_activity: {
        Args: {
          p_activity_end_at: string
          p_activity_ref: string
          p_activity_revision: string | null
          p_activity_start_at: string
          p_link_id: string
          p_occurrence_id: string
          p_recorded_at: string
        }
        Returns: Json
      }
      attach_unlinked_source_activity: {
        Args: {
          p_activity_end_at: string
          p_activity_ref: string
          p_activity_revision: string | null
          p_activity_start_at: string
          p_occurrence_id: string
          p_recorded_at: string
          p_source: string
        }
        Returns: Json
      }
      agent_brief_refresh_funded: {
        Args: { p_brief_microdollars: number }
        Returns: {
          funded: boolean
          needed_microdollars: number
          remaining_microdollars: number
          resets_at: string
        }[]
      }
      begin_daily_brief:
        | {
            Args: {
              p_expected_revision: number
              p_installation_id: string
              p_retry: boolean
            }
            Returns: Json
          }
        | {
            Args: {
              p_expected_revision: number
              p_installation_id: string
              p_moves: boolean
              p_refresh: boolean
              p_retry: boolean
            }
            Returns: Json
          }
      bind_behaviorlog_restore_apply_payload: {
        Args: { restore_payload: Json }
        Returns: string
      }
      calendar_agent_begin_attempt: {
        Args: {
          client_nonce: string
          expected_client_id: string
          expected_generation: number
          expected_subject: string
          owner_id: string
          return_target: string
          state_digest: string
          verifier_ciphertext: string
        }
        Returns: number
      }
      calendar_agent_consume_attempt: {
        Args: { state_digest: string }
        Returns: Json
      }
      calendar_agent_disconnect: {
        Args: {
          expected_generation: number
          expected_subject: string
          next_status: string
          owner_id: string
        }
        Returns: string
      }
      calendar_agent_install_credential: {
        Args: {
          expected_client_id: string
          expected_generation: number
          expected_state_hash: string
          expected_subject: string
          owner_id: string
          token_ciphertext: string
        }
        Returns: boolean
      }
      calendar_agent_read_credential: {
        Args: {
          expected_generation: number
          expected_subject: string
          owner_id: string
        }
        Returns: string
      }
      calendar_begin_attempt: {
        Args: {
          client_nonce: string
          expected_generation: number
          expected_subject: string
          owner_id: string
          return_target: string
          state_digest: string
          verifier_ciphertext: string
        }
        Returns: number
      }
      calendar_consume_attempt: {
        Args: { state_digest: string }
        Returns: Json
      }
      calendar_disconnect: {
        Args: {
          expected_generation: number
          expected_subject: string
          next_status: string
          owner_id: string
        }
        Returns: string
      }
      calendar_install_credential: {
        Args: {
          expected_generation: number
          expected_state_hash: string
          expected_subject: string
          owner_id: string
          token_ciphertext: string
        }
        Returns: boolean
      }
      calendar_read_credential: {
        Args: {
          expected_generation: number
          expected_subject: string
          owner_id: string
        }
        Returns: string
      }
      coach_behavior_change_state: { Args: never; Returns: Json }
      coach_due_accounts: {
        Args: { p_after: string; p_limit: number }
        Returns: {
          local_date: string
          user_id: string
        }[]
      }
      coach_propose_behavior_change: {
        Args: { p_proposal: Json; p_run_id: string }
        Returns: Json
      }
      coach_record_signals: {
        Args: { p_run_id: string; p_signal_version: string; p_signals: Json }
        Returns: number
      }
      coach_read_signals: {
        Args: { p_local_date: string }
        Returns: Json
      }
      coach_tip_history: {
        Args: { p_since: string }
        Returns: Json
      }
      coach_tips_due_accounts: {
        Args: { p_after: string; p_limit: number }
        Returns: {
          local_date: string
          user_id: string
        }[]
      }
      coach_write_tips: {
        Args: { p_run_id: string; p_tips: Json }
        Returns: number
      }
      commit_note_shortcut_state: {
        Args: {
          expected_context: Json
          next_state: Json
          require_enabled: boolean
        }
        Returns: Json
      }
      connector_begin_attempt: {
        Args: {
          client_nonce: string
          expected_generation: number
          owner_id: string
          provider_key: string
          return_target: string
          state_digest: string
          verifier_ciphertext: string
        }
        Returns: number
      }
      connector_consume_attempt: {
        Args: { provider_key: string; state_digest: string }
        Returns: Json
      }
      connector_disconnect: {
        Args: {
          expected_generation: number
          next_status: string
          owner_id: string
          provider_key: string
        }
        Returns: number
      }
      connector_install_credential: {
        Args: {
          credential_ciphertext: string
          expected_generation: number
          expected_state_hash: string
          owner_id: string
          provider_account_digest: string
          provider_key: string
        }
        Returns: number
      }
      connector_read_credential: {
        Args: {
          expected_account_digest: string
          expected_generation: number
          owner_id: string
          provider_key: string
        }
        Returns: string
      }
      connector_replace_credential: {
        Args: {
          credential_ciphertext: string
          expected_account_digest: string
          expected_generation: number
          owner_id: string
          provider_key: string
        }
        Returns: boolean
      }
      consume_launch_rate_limit: {
        Args: { p_action: string }
        Returns: {
          allowed: boolean
          limit_count: number
          remaining: number
          reset_at: string
          retry_after_seconds: number
        }[]
      }
      consume_travel_route_quota: {
        Args: never
        Returns: {
          allowed: boolean
          retry_after_seconds: number
        }[]
      }
      create_behavior_with_definition_event: {
        Args: { behavior_payload: Json; definition_event_plan: Json }
        Returns: Json
      }
      create_behavior_group_with_schedule_graphs: {
        Args: { items: Json }
        Returns: Json
      }
      create_behavior_with_schedule_graph: {
        Args: {
          behavior_payload: Json
          configuration_event_plan: Json
          definition_event_plan: Json
          schedule_graph: Json
        }
        Returns: Json
      }
      create_period: {
        Args: {
          p_end_on: string
          p_label: string
          p_note: string
          p_start_on: string
        }
        Returns: {
          created_at: string
          end_on: string | null
          id: string
          label: string
          note: string | null
          revision: number
          start_on: string
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "periods"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      create_period_if_absent: {
        Args: {
          p_end_on: string
          p_label: string
          p_note: string
          p_start_on: string
        }
        Returns: {
          created: boolean
          created_at: string
          end_on: string | null
          id: string
          label: string
          note: string | null
          revision: number
          start_on: string
          updated_at: string
          user_id: string
        }[]
      }
      delete_period: {
        Args: { p_expected_revision: number; p_id: string }
        Returns: string[]
      }
      purge_ended_daily_brief_days: { Args: never; Returns: number }
      record_brief_opportunity_proposals: {
        Args: {
          p_agent_run_id: string
          p_local_date: string
          p_proposals: Json
          p_supersede?: boolean
        }
        Returns: {
          agent_run_id: string | null
          behavior_id: string
          created_at: string
          id: string
          line: Json
          local_date: string
          occurrence_id: string | null
          proposed_end_at: string
          proposed_start_at: string
          reason: string | null
          replaces_proposal_id: string | null
          source: string
          status: string
          status_changed_at: string | null
          updated_at: string
          user_id: string
        }[]
      }
      update_behavior_group_with_schedule_graphs: {
        Args: { items: Json }
        Returns: Json
      }
      reorder_sub_behaviors: {
        Args: { ordered_behavior_ids: string[]; target_parent_behavior_id: string }
        Returns: number
      }
      save_daily_brief: {
        Args: {
          p_briefing: Json
          p_expected_revision: number
          p_installation_id: string
          p_lease_token: string
          p_refresh: boolean
          p_run_id: string
          p_with_moves: boolean
        }
        Returns: boolean
      }
      finish_daily_brief: {
        Args: {
          p_expected_revision: number
          p_installation_id: string
          p_lease_token: string
          p_success: boolean
        }
        Returns: boolean
      }
      get_export_page_read_bundle: {
        Args: { range_end_local_date: string; range_start_local_date: string }
        Returns: Json
      }
      get_export_page_summary: {
        Args: {
          include_archived: boolean
          include_time_tracking: boolean
          range_end_local_date: string
          range_start_local_date: string
          through_started_at: string
        }
        Returns: Json
      }
      integration_apply_day_note_write: {
        Args: {
          p_expected_revision: string
          p_hash: string
          p_key: string
          p_local_date: string
          p_note: string
        }
        Returns: Json
      }
      integration_apply_period_write: {
        Args: {
          p_end_on: string
          p_expected_revision: string
          p_hash: string
          p_key: string
          p_label: string
          p_note: string
          p_operation: string
          p_period_id: string
          p_start_on: string
        }
        Returns: Json
      }
      integration_apply_write: {
        Args: {
          p_args: Json
          p_as_of: string
          p_external_ref?: string
          p_hash: string
          p_key: string
          p_operation: string
          p_rpc: string
        }
        Returns: Json
      }
      integration_find_external_reference: {
        Args: { p_entity_type: string; p_external_id: string }
        Returns: string
      }
      integration_idempotency_begin: {
        Args: {
          p_idempotency_key: string
          p_operation: string
          p_request_hash: string
        }
        Returns: {
          result: Json
          state: string
        }[]
      }
      integration_idempotency_complete: {
        Args: {
          p_idempotency_key: string
          p_request_hash: string
          p_result: Json
        }
        Returns: boolean
      }
      integration_idempotency_release: {
        Args: { p_idempotency_key: string; p_request_hash: string }
        Returns: boolean
      }
      integration_link_external_reference: {
        Args: {
          p_entity_id: string
          p_entity_type: string
          p_external_id: string
        }
        Returns: string
      }
      integration_list_external_references: {
        Args: { p_entity_ids: string[]; p_entity_type: string }
        Returns: {
          entity_id: string
          external_id: string
        }[]
      }
      integration_lock_write: {
        Args: { p_hash: string; p_key: string; p_operation: string }
        Returns: Json
      }
      integration_record_activity: {
        Args: {
          p_error_code: string
          p_operation: string
          p_outcome: string
          p_target_ids: string[]
        }
        Returns: undefined
      }
      keep_moved_occurrence: {
        Args: { p_conflict_id: string }
        Returns: {
          behavior_id: string
          conflicting_occurrence_id: string | null
          created_at: string
          detected_at: string
          id: string
          local_date: string
          move_id: string
          occurrence_id: string
          resolved_at: string | null
          status: string
          updated_at: string
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "move_conflicts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      leave_reminder_google_subject: { Args: never; Returns: string }
      list_my_occurrence_time_session_history: {
        Args: {
          cursor_session_id: string
          cursor_started_at: string
          include_archived: boolean
          page_size: number
          range_end_local_date: string
          range_start_local_date: string
          through_started_at: string
        }
        Returns: {
          behavior_id: string
          id: string
          occurrence_id: string
          started_at: string
          stopped_at: string
          user_id: string
        }[]
      }
      list_my_occurrence_time_sessions: {
        Args: { occurrence_ids: string[] }
        Returns: {
          behavior_id: string
          id: string
          occurrence_id: string
          started_at: string
          stopped_at: string
          user_id: string
        }[]
      }
      manage_categories: {
        Args: {
          behavior_changes: Json
          expected_categories: Json
          next_categories: Json
        }
        Returns: undefined
      }
      mark_occurrence_sync_fresh_if_configuration_current: {
        Args: {
          expected_behavior_configuration_events: Json
          expected_sync_state_exists: boolean
          expected_sync_state_version: number
          target_behavior_count: number
          target_created_count: number
          target_deleted_count: number
          target_last_successful_sync_at: string
          target_last_synced_local_date: string
          target_synced_through_local_date: string
          target_timezone: string
          target_updated_count: number
          target_user_id: string
        }
        Returns: Json
      }
      move_occurrence_for_day:
        | {
            Args: {
              p_duration_source: string
              p_expected_revision: string
              p_idempotency_key?: string
              p_occurrence_id: string
              p_planned_seconds: number
              p_proposal_id?: string
              p_reason?: string
              p_request_hash?: string
              p_to_end_at: string
              p_to_start_at: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_duration_source: string
              p_expected_revision: string
              p_idempotency_key: string
              p_occurrence_id: string
              p_planned_seconds: number
              p_proposal_id?: string
              p_reason?: string
              p_request_hash: string
              p_routine_parent_id: string
              p_routine_prefix: Json
              p_routine_start_at: string
              p_to_end_at: string
              p_to_start_at: string
            }
            Returns: Json
          }
      oauth_approve_consent: {
        Args: {
          p_client_id: string
          p_code_challenge: string
          p_code_hash: string
          p_redirect_uri: string
          p_resource: string
          p_scopes: string[]
        }
        Returns: Json
      }
      oauth_consume_rate_limit: {
        Args: { p_action: string; p_grant_id: string; p_source_hash: string }
        Returns: Json
      }
      oauth_create_pending: {
        Args: {
          p_browser_hash: string
          p_client_id: string
          p_code_challenge: string
          p_offline_access: boolean
          p_redirect_uri: string
          p_resource: string
          p_scopes: string[]
          p_state: string
        }
        Returns: string
      }
      oauth_exchange_authorization_code: {
        Args: {
          p_access_token_hash: string
          p_client_id: string
          p_code_hash: string
          p_code_verifier: string
          p_redirect_uri: string
          p_refresh_token_hash: string
          p_resource: string
        }
        Returns: Json
      }
      oauth_finish_pending: {
        Args: {
          p_browser_hash: string
          p_code_hash: string
          p_id: string
          p_scopes: string[]
        }
        Returns: Json
      }
      oauth_get_client: { Args: { p_client_id: string }; Returns: Json }
      oauth_list_activity: {
        Args: { p_before?: string; p_limit?: number }
        Returns: {
          activity_id: number
          client_name: string
          error_code: string
          grant_id: string
          occurred_at: string
          operation: string
          outcome: string
        }[]
      }
      oauth_list_grants: {
        Args: never
        Returns: {
          client_id: string
          client_name: string
          client_uri: string
          created_at: string
          grant_id: string
          last_used_at: string
          logo_uri: string
          scopes: string[]
          verified_client: string
        }[]
      }
      oauth_purge_expired: { Args: never; Returns: Json }
      oauth_read_pending: {
        Args: { p_browser_hash: string; p_id: string }
        Returns: Json
      }
      oauth_register_client: {
        Args: {
          p_application_type: string
          p_client_id: string
          p_client_name: string
          p_client_uri: string
          p_logo_uri: string
          p_metadata: Json
          p_metadata_expires_at: string
          p_redirect_uris: string[]
          p_registration_type: string
          p_verified_client: string
        }
        Returns: Json
      }
      oauth_revoke_all_grants: { Args: never; Returns: number }
      oauth_revoke_grant: { Args: { p_grant_id: string }; Returns: boolean }
      oauth_revoke_token: {
        Args: { p_client_id: string; p_token_hash: string }
        Returns: boolean
      }
      oauth_rotate_refresh_token: {
        Args: {
          p_access_token_hash: string
          p_client_id: string
          p_next_refresh_token_hash: string
          p_refresh_token_hash: string
          p_resource: string
          p_scopes: string[]
        }
        Returns: Json
      }
      oauth_verify_access_token: {
        Args: { p_access_token_hash: string; p_resource: string }
        Returns: Json
      }
      purge_expired_agent_run_contents: { Args: never; Returns: number }
      purge_ended_brief_move_text: { Args: never; Returns: number }
      purge_expired_completion_place_labels: { Args: never; Returns: number }
      purge_account_sync_tombstones: {
        Args: { p_max_users?: number }
        Returns: number
      }
      read_account_sync_changes: {
        Args: {
          p_after: number
          p_contract: number
          p_epoch: string
          p_max_rows?: number
        }
        Returns: Json
      }
      read_account_sync_digest: { Args: { p_contract: number }; Returns: Json }
      read_account_sync_snapshot:
        | { Args: never; Returns: Json }
        | { Args: { contract: number }; Returns: Json }
      read_advisor_analysis_snapshot: {
        Args: {
          history_start_local_date: string
          include_notes: boolean
          include_reminders: boolean
          revision_only: boolean
          selected_behavior_ids: string[]
          target_local_date: string
        }
        Returns: Json
      }
      read_advisor_cadence_revision: {
        Args: {
          history_occurrence_limit: number
          history_session_limit: number
          history_start_local_date: string
          selected_behavior_ids: string[]
          target_local_date: string
        }
        Returns: string
      }
      read_advisor_cadence_snapshot: {
        Args: {
          history_occurrence_limit: number
          history_session_limit: number
          history_start_local_date: string
          selected_behavior_ids: string[]
          target_local_date: string
        }
        Returns: Json
      }
      read_ai_settings: { Args: never; Returns: Json }
      read_daily_brief_preferences: { Args: never; Returns: Json }
      read_daily_brief_tip_history: { Args: never; Returns: Json }
      read_day_note_shortcut_context: { Args: never; Returns: Json }
      read_behavior_change_proposal: {
        Args: { p_proposal_id?: string; p_today: string }
        Returns: Json
      }
      read_note_shortcut_context: {
        Args: { target_behavior_id: string }
        Returns: Json
      }
      record_brief_move_proposals: {
        Args: {
          p_agent_run_id: string
          p_local_date: string
          p_proposals: Json
          p_supersede?: boolean
        }
        Returns: {
          agent_run_id: string | null
          behavior_id: string
          created_at: string
          expected_revision: string
          id: string
          line: Json
          local_date: string
          move_id: string | null
          occurrence_id: string
          option_refs: Json
          proposed_end_at: string
          proposed_start_at: string
          reason: string | null
          replaces_proposal_id: string | null
          source: string
          status: string
          status_changed_at: string | null
          updated_at: string
          user_id: string
        }[]
      }
      record_daily_brief_tip: {
        Args: {
          p_expected_revision: number
          p_fingerprint: string
          p_installation_id: string
          p_lease_token: string
        }
        Returns: boolean
      }
      record_occurrence_move_reason: {
        Args: { p_move_id: string; p_person_reason: string }
        Returns: string
      }
      release_advisor_day_context_read: {
        Args: { p_client_id: string; p_lease_token: string }
        Returns: boolean
      }
      release_daily_brief: {
        Args: {
          p_expected_revision: number
          p_installation_id: string
          p_lease_token: string
        }
        Returns: boolean
      }
      remove_opportunity_occurrence: {
        Args: { target_occurrence_id: string }
        Returns: Json
      }
      remove_source_match: {
        Args: {
          p_match_id: string
          p_recorded_at: string
        }
        Returns: Json
      }
      replay_routine_move: {
        Args: {
          p_idempotency_key: string
          p_occurrence_id: string
          p_request_hash: string
        }
        Returns: Json
      }
      reserve_agent_spend: {
        Args: {
          p_estimated_microdollars: number
          p_model: string
          p_run_id: string
        }
        Returns: {
          allowed: boolean
          reason: string
          reservation_id: string
          resets_at: string
          retry_after_seconds: number
        }[]
      }
      reserve_travel_provider_spend: {
        Args: { requested_microdollars: number }
        Returns: {
          allowed: boolean
          resets_at: string
          retry_after_seconds: number
        }[]
      }
      revert_occurrence_move: {
        Args: {
          p_expected_revision: string
          p_idempotency_key?: string
          p_move_id?: string
          p_occurrence_id: string
          p_request_hash?: string
        }
        Returns: Json
      }
      revert_routine_occurrence_move: {
        Args: {
          p_expected_revision: string
          p_idempotency_key: string
          p_move_id?: string
          p_occurrence_id: string
          p_request_hash?: string
        }
        Returns: Json
      }
      save_daily_brief_preferences: {
        Args: {
          p_enabled: boolean
          p_expected_revision: number
          p_include_calendar: boolean
        }
        Returns: Json
      }
      save_daily_brief_preferences_v2: {
        Args: {
          p_enabled: boolean
          p_expected_revision: number
          p_include_calendar: boolean
          p_include_notes: boolean
          p_include_reminder_history: boolean
        }
        Returns: Json
      }
      save_daily_brief_preferences_v3: {
        Args: {
          p_enabled: boolean
          p_expected_revision: number
          p_include_calendar: boolean
          p_include_hevy: boolean
          p_include_icloud_calendar: boolean
          p_include_notes: boolean
          p_include_outlook_calendar: boolean
          p_include_reminder_history: boolean
        }
        Returns: Json
      }
      save_ai_settings: {
        Args: {
          p_chat_enabled: boolean
          p_daily_brief_enabled: boolean
          p_exclude_google_calendar: boolean
          p_exclude_hevy: boolean
          p_exclude_icloud_calendar: boolean
          p_exclude_outlook_calendar: boolean
          p_expected_revision: number
          p_include_notes: boolean
          p_include_reminder_history: boolean
          p_tips_enabled: boolean
          p_use_connected_sources: boolean
        }
        Returns: Json
      }
      save_daily_brief_preferences_v4: {
        Args: {
          p_enabled: boolean
          p_exclude_google_calendar: boolean
          p_exclude_hevy: boolean
          p_exclude_icloud_calendar: boolean
          p_exclude_outlook_calendar: boolean
          p_expected_revision: number
          p_include_notes: boolean
          p_include_reminder_history: boolean
          p_use_connected_sources: boolean
        }
        Returns: Json
      }
      save_day_note: {
        Args: {
          expected_note: string
          next_note: string
          target_local_date: string
        }
        Returns: {
          created_at: string
          id: string
          local_date: string
          note: string | null
          revision: number
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "day_notes"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      save_day_note_with_shortcut: {
        Args: {
          expected_note: string
          next_note: string
          target_local_date: string
          used_shortcut: boolean
        }
        Returns: {
          created_at: string
          id: string
          local_date: string
          note: string | null
          revision: number
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "day_notes"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      save_place_label_settings: {
        Args: {
          expected_updated_at: string
          next_enabled: boolean
          next_marker_prompt_dismissed: boolean
          next_retention: string
          retention_cutoff: string
        }
        Returns: {
          enabled: boolean
          enabled_at: string | null
          id: string
          marker_prompt_dismissed_at: string | null
          retention: string
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "place_label_settings"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      set_behavior_default_length: {
        Args: {
          p_behavior_id: string
          p_expected_revision: string
          p_minutes: number
        }
        Returns: Json
      }
      set_behavior_move_preference: {
        Args: {
          p_behavior_id: string
          p_never_suggest_move: boolean
        }
        Returns: {
          behavior_id: string
          never_suggest_add: boolean
          never_suggest_move: boolean
          updated_at: string
          user_id: string
        }
      }
      set_behavior_opportunity_preference: {
        Args: {
          p_behavior_id: string
          p_never_suggest_add: boolean
        }
        Returns: {
          behavior_id: string
          never_suggest_add: boolean
          never_suggest_move: boolean
          updated_at: string
          user_id: string
        }
      }
      settle_agent_spend: {
        Args: { p_actual_microdollars: number; p_reservation_id: string }
        Returns: boolean
      }
      sync_move_conflicts: {
        Args: { p_conflicts: Json; p_local_date: string }
        Returns: {
          behavior_id: string
          conflicting_occurrence_id: string | null
          created_at: string
          detected_at: string
          id: string
          local_date: string
          move_id: string
          occurrence_id: string
          resolved_at: string | null
          status: string
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "move_conflicts"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      update_behavior_with_definition_event: {
        Args: {
          behavior_payload: Json
          definition_event_plan: Json
          expected_definition: Json
          target_behavior_id: string
        }
        Returns: Json
      }
      update_behavior_with_schedule_graph: {
        Args: {
          behavior_payload: Json
          configuration_event_plan: Json
          definition_event_plan: Json
          expected_definition: Json
          expected_schedule_graph: Json
          expected_updated_at: string
          schedule_graph: Json
          target_behavior_id: string
        }
        Returns: Json
      }
      update_occurrence_note_with_shortcut: {
        Args: {
          expected_note: string
          next_note: string
          target_occurrence_id: string
          used_shortcut: boolean
        }
        Returns: {
          added_by: string | null
          behavior_configuration_event_id: string | null
          behavior_id: string
          behavior_schedule_slot_id: string | null
          completed_at: string | null
          created_at: string
          effective_end_at: string | null
          effective_start_at: string | null
          id: string
          local_date: string
          note: string | null
          origin: string
          schedule_end_time: string | null
          schedule_kind: string
          schedule_preset: string | null
          schedule_range_identity: number | null
          schedule_start_time: string
          scheduled_for: string
          status: string
          status_marked_at: string | null
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "occurrences"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      update_period: {
        Args: {
          p_end_on: string
          p_expected_revision: number
          p_id: string
          p_label: string
          p_note: string
          p_start_on: string
        }
        Returns: {
          created_at: string
          end_on: string | null
          id: string
          label: string
          note: string | null
          revision: number
          start_on: string
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "periods"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      update_profile_and_behavior_timezones_with_config_events: {
        Args: {
          behavior_changes: Json
          expected_profile_timezone: string
          target_timezone: string
        }
        Returns: Json
      }
      upsert_behavior_advisor_estimates: {
        Args: {
          p_estimates: Json
        }
        Returns: number
      }
      withdraw_brief_move_proposal: {
        Args: { p_proposal_id: string }
        Returns: {
          agent_run_id: string | null
          behavior_id: string
          created_at: string
          expected_revision: string
          id: string
          line: Json
          local_date: string
          move_id: string | null
          occurrence_id: string
          option_refs: Json
          proposed_end_at: string
          proposed_start_at: string
          reason: string | null
          replaces_proposal_id: string | null
          source: string
          status: string
          status_changed_at: string | null
          updated_at: string
          user_id: string
        }
      }
      withdraw_brief_opportunity_proposal: {
        Args: { p_proposal_id: string }
        Returns: {
          agent_run_id: string | null
          behavior_id: string
          created_at: string
          id: string
          line: Json
          local_date: string
          occurrence_id: string | null
          proposed_end_at: string
          proposed_start_at: string
          reason: string | null
          replaces_proposal_id: string | null
          source: string
          status: string
          status_changed_at: string | null
          updated_at: string
          user_id: string
        }
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {},
  },
} as const

