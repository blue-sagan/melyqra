export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      admin_users: {
        Row: {
          created_at: string
          email: string
          id: string
          merchant_id: string | null
          role: string
        }
        Insert: {
          created_at?: string
          email: string
          id: string
          merchant_id?: string | null
          role: string
        }
        Update: {
          created_at?: string
          email?: string
          id?: string
          merchant_id?: string | null
          role?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_users_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
        ]
      }
      api_keys: {
        Row: {
          created_at: string
          id: string
          key_hash: string
          key_prefix: string
          last_used_at: string | null
          merchant_id: string
          name: string
          revoked_at: string | null
          scopes: string[]
        }
        Insert: {
          created_at?: string
          id?: string
          key_hash: string
          key_prefix: string
          last_used_at?: string | null
          merchant_id: string
          name?: string
          revoked_at?: string | null
          scopes?: string[]
        }
        Update: {
          created_at?: string
          id?: string
          key_hash?: string
          key_prefix?: string
          last_used_at?: string | null
          merchant_id?: string
          name?: string
          revoked_at?: string | null
          scopes?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "api_keys_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_logs: {
        Row: {
          action: string
          actor: string
          created_at: string
          detail: Json
          id: number
          ip: string | null
          merchant_id: string | null
          request_id: string | null
          target: string | null
        }
        Insert: {
          action: string
          actor: string
          created_at?: string
          detail?: Json
          id?: never
          ip?: string | null
          merchant_id?: string | null
          request_id?: string | null
          target?: string | null
        }
        Update: {
          action?: string
          actor?: string
          created_at?: string
          detail?: Json
          id?: never
          ip?: string | null
          merchant_id?: string | null
          request_id?: string | null
          target?: string | null
        }
        Relationships: []
      }
      auth_nonces: {
        Row: {
          expires_at: string
          nonce: string
        }
        Insert: {
          expires_at: string
          nonce: string
        }
        Update: {
          expires_at?: string
          nonce?: string
        }
        Relationships: []
      }
      collections: {
        Row: {
          amount: number
          bill_ref: string | null
          created_at: string
          destination_id: string | null
          id: string
          merchant_id: string
          msisdn: string | null
          raw: Json
          result_code: number | null
          result_desc: string | null
          trans_id: string
          transaction_time: string | null
          verification_status: string
        }
        Insert: {
          amount: number
          bill_ref?: string | null
          created_at?: string
          destination_id?: string | null
          id: string
          merchant_id: string
          msisdn?: string | null
          raw?: Json
          result_code?: number | null
          result_desc?: string | null
          trans_id: string
          transaction_time?: string | null
          verification_status?: string
        }
        Update: {
          amount?: number
          bill_ref?: string | null
          created_at?: string
          destination_id?: string | null
          id?: string
          merchant_id?: string
          msisdn?: string | null
          raw?: Json
          result_code?: number | null
          result_desc?: string | null
          trans_id?: string
          transaction_time?: string | null
          verification_status?: string
        }
        Relationships: [
          {
            foreignKeyName: "collections_destination_id_fkey"
            columns: ["destination_id"]
            isOneToOne: false
            referencedRelation: "destinations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collections_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
        ]
      }
      destinations: {
        Row: {
          account_reference: string | null
          c2b_registered_at: string | null
          created_at: string
          id: string
          merchant_id: string
          passkey_encrypted: string
          shortcode: string
          status: string
          type: string
        }
        Insert: {
          account_reference?: string | null
          c2b_registered_at?: string | null
          created_at?: string
          id: string
          merchant_id: string
          passkey_encrypted: string
          shortcode: string
          status?: string
          type: string
        }
        Update: {
          account_reference?: string | null
          c2b_registered_at?: string | null
          created_at?: string
          id?: string
          merchant_id?: string
          passkey_encrypted?: string
          shortcode?: string
          status?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "destinations_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
        ]
      }
      merchants: {
        Row: {
          created_at: string
          id: string
          name: string
          signing_secret_encrypted: string
          status: string
          updated_at: string
          webhook_url: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          signing_secret_encrypted: string
          status?: string
          updated_at?: string
          webhook_url?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          signing_secret_encrypted?: string
          status?: string
          updated_at?: string
          webhook_url?: string | null
        }
        Relationships: []
      }
      payment_events: {
        Row: {
          actor: string
          created_at: string
          data: Json
          event_type: string
          from_status: string | null
          id: number
          merchant_id: string
          payment_id: string
          to_status: string | null
        }
        Insert: {
          actor: string
          created_at?: string
          data?: Json
          event_type: string
          from_status?: string | null
          id?: never
          merchant_id: string
          payment_id: string
          to_status?: string | null
        }
        Update: {
          actor?: string
          created_at?: string
          data?: Json
          event_type?: string
          from_status?: string | null
          id?: never
          merchant_id?: string
          payment_id?: string
          to_status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payment_events_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
        ]
      }
      payments: {
        Row: {
          account_reference: string
          amount: number
          callback_data: Json
          checkout_request_id: string | null
          created_at: string
          currency: string
          description: string | null
          destination_id: string
          failure_reason: string | null
          id: string
          idempotency_key: string
          merchant_id: string
          merchant_reference: string | null
          merchant_request_id: string | null
          mpesa_receipt: string | null
          phone: string
          provider_reference: string | null
          request_body_hash: string
          result_code: number | null
          result_desc: string | null
          settlement_id: string | null
          status: string
          updated_at: string
        }
        Insert: {
          account_reference: string
          amount: number
          callback_data?: Json
          checkout_request_id?: string | null
          created_at?: string
          currency?: string
          description?: string | null
          destination_id: string
          failure_reason?: string | null
          id: string
          idempotency_key: string
          merchant_id: string
          merchant_reference?: string | null
          merchant_request_id?: string | null
          mpesa_receipt?: string | null
          phone: string
          provider_reference?: string | null
          request_body_hash: string
          result_code?: number | null
          result_desc?: string | null
          settlement_id?: string | null
          status: string
          updated_at?: string
        }
        Update: {
          account_reference?: string
          amount?: number
          callback_data?: Json
          checkout_request_id?: string | null
          created_at?: string
          currency?: string
          description?: string | null
          destination_id?: string
          failure_reason?: string | null
          id?: string
          idempotency_key?: string
          merchant_id?: string
          merchant_reference?: string | null
          merchant_request_id?: string | null
          mpesa_receipt?: string | null
          phone?: string
          provider_reference?: string | null
          request_body_hash?: string
          result_code?: number | null
          result_desc?: string | null
          settlement_id?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payments_destination_id_fkey"
            columns: ["destination_id"]
            isOneToOne: false
            referencedRelation: "destinations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_settlement_id_fkey"
            columns: ["settlement_id"]
            isOneToOne: false
            referencedRelation: "settlements"
            referencedColumns: ["id"]
          },
        ]
      }
      schema_migrations: {
        Row: {
          applied_at: string
          name: string
        }
        Insert: {
          applied_at?: string
          name: string
        }
        Update: {
          applied_at?: string
          name?: string
        }
        Relationships: []
      }
      settlements: {
        Row: {
          amount: number
          created_at: string
          currency: string
          id: string
          merchant_id: string
          notes: string | null
          payment_count: number
          processed_at: string | null
          provider: string | null
          provider_reference: string | null
          reference: string
          status: string
          updated_at: string
        }
        Insert: {
          amount: number
          created_at?: string
          currency?: string
          id: string
          merchant_id: string
          notes?: string | null
          payment_count?: number
          processed_at?: string | null
          provider?: string | null
          provider_reference?: string | null
          reference: string
          status?: string
          updated_at?: string
        }
        Update: {
          amount?: number
          created_at?: string
          currency?: string
          id?: string
          merchant_id?: string
          notes?: string | null
          payment_count?: number
          processed_at?: string | null
          provider?: string | null
          provider_reference?: string | null
          reference?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "settlements_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
        ]
      }
      webhook_deliveries: {
        Row: {
          attempts: number
          created_at: string
          event_id: string
          event_type: string
          id: string
          last_error: string | null
          last_status_code: number | null
          max_attempts: number
          merchant_id: string
          next_attempt_at: string
          payload: Json
          payment_id: string | null
          status: string
          updated_at: string
          url: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          event_id: string
          event_type: string
          id?: string
          last_error?: string | null
          last_status_code?: number | null
          max_attempts?: number
          merchant_id: string
          next_attempt_at?: string
          payload: Json
          payment_id?: string | null
          status?: string
          updated_at?: string
          url: string
        }
        Update: {
          attempts?: number
          created_at?: string
          event_id?: string
          event_type?: string
          id?: string
          last_error?: string | null
          last_status_code?: number | null
          max_attempts?: number
          merchant_id?: string
          next_attempt_at?: string
          payload?: Json
          payment_id?: string | null
          status?: string
          updated_at?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhook_deliveries_merchant_id_fkey"
            columns: ["merchant_id"]
            isOneToOne: false
            referencedRelation: "merchants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "webhook_deliveries_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "payments"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      current_merchant_id: { Args: never; Returns: string }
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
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
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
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
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
