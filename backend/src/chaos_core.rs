//! Pure Rust Chaos Overdrive state machine, combo/fever escalation,
//! destruction counters, and deterministic scoring rules.

#[derive(Debug, Clone, PartialEq)]
pub struct ChaosEventInput {
    pub kind: String,
    pub target_kind: String,
    pub count: u32,
    pub speed_mps: f64,
    pub over_water: bool,
    pub stan_mounted: bool,
    pub espresso_active: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChaosSyncRequest {
    pub session_id: String,
    pub chaos_enabled: bool,
    pub dt_sec: f64,
    pub speed_mps: f64,
    pub over_water: bool,
    pub stan_mounted: bool,
    pub espresso_active: bool,
    pub events: Vec<ChaosEventInput>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChaosSyncResponse {
    pub session_id: String,
    pub chaos_enabled: bool,
    pub stage: u8,
    pub stage_label: String,
    pub combo: u32,
    pub max_combo: u32,
    pub score: u64,
    pub fever: f64,
    pub combo_timer_sec: f64,
    pub multiplier: u32,
    pub trees_smashed: u32,
    pub props_smashed: u32,
    pub waymos_smashed: u32,
    pub slams: u32,
    pub lasers_fired: u32,
    pub stan_orbits: u32,
    pub latest_banner: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ChaosCore {
    pub session_id: String,
    pub chaos_enabled: bool,
    pub stage: u8,
    pub combo: u32,
    pub max_combo: u32,
    pub score: u64,
    pub fever: f64,
    pub combo_timer_sec: f64,
    pub trees_smashed: u32,
    pub props_smashed: u32,
    pub waymos_smashed: u32,
    pub slams: u32,
    pub lasers_fired: u32,
    pub stan_orbits: u32,
    pub latest_banner: Option<String>,
}

impl Default for ChaosCore {
    fn default() -> Self {
        Self::new("default")
    }
}

impl ChaosCore {
    pub fn new(session_id: impl Into<String>) -> Self {
        Self {
            session_id: session_id.into(),
            chaos_enabled: false,
            stage: 0,
            combo: 0,
            max_combo: 0,
            score: 0,
            fever: 0.0,
            combo_timer_sec: 0.0,
            trees_smashed: 0,
            props_smashed: 0,
            waymos_smashed: 0,
            slams: 0,
            lasers_fired: 0,
            stan_orbits: 0,
            latest_banner: None,
        }
    }

    pub fn reset(&mut self) -> ChaosSyncResponse {
        let sid = self.session_id.clone();
        *self = Self::new(sid);
        self.to_response()
    }

    pub fn stage_label(stage: u8) -> &'static str {
        match stage {
            1 => "1단계 · 각성",
            2 => "2단계 · 뇌절 가속",
            3 => "3단계 · 쌈@뽕 FEVER",
            _ => "CALM",
        }
    }

    pub fn sync(&mut self, req: &ChaosSyncRequest) -> ChaosSyncResponse {
        self.chaos_enabled = req.chaos_enabled;
        let dt = req.dt_sec.clamp(0.0, 1.0);

        if !self.chaos_enabled {
            self.stage = 0;
            self.combo = 0;
            self.combo_timer_sec = 0.0;
            self.fever = (self.fever - dt * 20.0).max(0.0);
            self.latest_banner = None;
            return self.to_response();
        }

        // Gentle fever decay and combo timeout
        if self.combo_timer_sec > 0.0 {
            self.combo_timer_sec = (self.combo_timer_sec - dt).max(0.0);
            if self.combo_timer_sec <= 0.0 {
                self.combo = 0;
            }
        }
        let passive_drain = if req.espresso_active || req.over_water || req.stan_mounted {
            1.5
        } else {
            4.5
        };
        self.fever = (self.fever - dt * passive_drain).max(0.0);

        // Passive chaos points for overwater helicopter turbo or 5x espresso velocity
        if req.over_water && req.speed_mps > 9.0 {
            self.fever = (self.fever + dt * 8.0).min(100.0);
            self.score = self.score.saturating_add((dt * 120.0) as u64);
        }
        if req.espresso_active && req.speed_mps > 16.0 {
            self.fever = (self.fever + dt * 10.0).min(100.0);
            self.score = self.score.saturating_add((dt * 220.0) as u64);
        }

        let prev_stage = self.stage;
        let mut banner: Option<String> = None;

        for ev in &req.events {
            let cnt = ev.count.max(1);
            match ev.kind.as_str() {
                "wing_slap" | "kick" | "flatten" | "laser_hit" | "stan_stomp" => {
                    self.combo = self.combo.saturating_add(cnt);
                    self.max_combo = self.max_combo.max(self.combo);
                    self.combo_timer_sec = 4.6;

                    let base_pts: u64 = match ev.target_kind.as_str() {
                        "waymo_moving" | "waymo_parked" => 450,
                        "tree" => 240,
                        "dessert" | "pinwheel" => 300,
                        _ => 180,
                    };
                    let kind_mult: u64 = match ev.kind.as_str() {
                        "flatten" => 2,
                        "laser_hit" => 2,
                        "stan_stomp" => 3,
                        _ => 1,
                    };
                    let mult = self.current_multiplier() as u64;
                    self.score = self
                        .score
                        .saturating_add(base_pts * kind_mult * mult * (cnt as u64));

                    let fever_gain = match ev.kind.as_str() {
                        "flatten" => 7.5 * (cnt as f64),
                        "laser_hit" => 6.0 * (cnt as f64),
                        "stan_stomp" => 9.0 * (cnt as f64),
                        _ => 5.5 * (cnt as f64),
                    };
                    self.fever = (self.fever + fever_gain).min(100.0);

                    match ev.target_kind.as_str() {
                        "tree" => self.trees_smashed = self.trees_smashed.saturating_add(cnt),
                        "waymo_moving" | "waymo_parked" => {
                            self.waymos_smashed = self.waymos_smashed.saturating_add(cnt)
                        }
                        _ => self.props_smashed = self.props_smashed.saturating_add(cnt),
                    }
                    if ev.kind == "flatten" {
                        self.slams = self.slams.saturating_add(1);
                        banner = Some("호떡 완료!".to_string());
                    } else if ev.kind == "wing_slap" {
                        banner = Some("날개 싸대기!".to_string());
                    } else if ev.kind == "kick" {
                        banner = Some("발차기 컷!".to_string());
                    }
                }
                "laser_fire" => {
                    self.lasers_fired = self.lasers_fired.saturating_add(1);
                    self.fever = (self.fever + 6.0).min(100.0);
                    self.score = self.score.saturating_add(250);
                    banner = Some("야르~ LASER!".to_string());
                }
                "espresso_overdose" => {
                    self.fever = (self.fever + 18.0).min(100.0);
                    self.score = self.score.saturating_add(500);
                    self.combo_timer_sec = self.combo_timer_sec.max(4.6);
                    banner = Some("에스프레소 치사량!".to_string());
                }
                "stan_orbit" => {
                    self.stan_orbits = self.stan_orbits.saturating_add(1);
                    self.combo = self.combo.saturating_add(3);
                    self.max_combo = self.max_combo.max(self.combo);
                    self.combo_timer_sec = 5.2;
                    self.fever = (self.fever + 32.0).min(100.0);
                    self.score = self.score.saturating_add(2500 * (self.current_multiplier() as u64));
                    banner = Some("STAN TO THE MOON!".to_string());
                }
                "water_heli_enter" => {
                    self.fever = (self.fever + 8.0).min(100.0);
                    banner = Some("물 위 프로펠러 풀가동!".to_string());
                }
                _ => {}
            }
        }

        self.stage = self.compute_stage();
        if self.stage > prev_stage && self.stage == 3 {
            banner = Some("쌈@뽕 OVERDRIVE!".to_string());
        } else if self.stage > prev_stage && self.stage == 2 && banner.is_none() {
            banner = Some("2단계 뇌절 가속!".to_string());
        } else if self.stage > prev_stage && self.stage == 1 && banner.is_none() {
            banner = Some("1단계 각성!".to_string());
        }
        self.latest_banner = banner;
        self.to_response()
    }

    pub fn compute_stage(&self) -> u8 {
        if !self.chaos_enabled {
            return 0;
        }
        if self.fever >= 78.0 || self.combo >= 15 {
            3
        } else if self.fever >= 40.0 || self.combo >= 7 {
            2
        } else if self.fever >= 10.0 || self.combo >= 2 {
            1
        } else {
            1
        }
    }

    pub fn current_multiplier(&self) -> u32 {
        match self.stage {
            3 => 5,
            2 => 3,
            1 => 2,
            _ => 1,
        }
    }

    pub fn to_response(&self) -> ChaosSyncResponse {
        ChaosSyncResponse {
            session_id: self.session_id.clone(),
            chaos_enabled: self.chaos_enabled,
            stage: self.stage,
            stage_label: Self::stage_label(self.stage).to_string(),
            combo: self.combo,
            max_combo: self.max_combo,
            score: self.score,
            fever: (self.fever * 100.0).round() / 100.0,
            combo_timer_sec: (self.combo_timer_sec * 100.0).round() / 100.0,
            multiplier: self.current_multiplier(),
            trees_smashed: self.trees_smashed,
            props_smashed: self.props_smashed,
            waymos_smashed: self.waymos_smashed,
            slams: self.slams,
            lasers_fired: self.lasers_fired,
            stan_orbits: self.stan_orbits,
            latest_banner: self.latest_banner.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_escalation_and_reset() {
        let mut core = ChaosCore::new("test_session");
        let req = ChaosSyncRequest {
            session_id: "test_session".to_string(),
            chaos_enabled: true,
            dt_sec: 0.1,
            speed_mps: 25.0,
            over_water: true,
            stan_mounted: false,
            espresso_active: true,
            events: vec![
                ChaosEventInput {
                    kind: "flatten".to_string(),
                    target_kind: "waymo_parked".to_string(),
                    count: 6,
                    speed_mps: 25.0,
                    over_water: true,
                    stan_mounted: false,
                    espresso_active: true,
                },
                ChaosEventInput {
                    kind: "stan_orbit".to_string(),
                    target_kind: "stan".to_string(),
                    count: 1,
                    speed_mps: 52.0,
                    over_water: false,
                    stan_mounted: false,
                    espresso_active: true,
                },
                ChaosEventInput {
                    kind: "flatten".to_string(),
                    target_kind: "tree".to_string(),
                    count: 7,
                    speed_mps: 25.0,
                    over_water: false,
                    stan_mounted: false,
                    espresso_active: true,
                },
            ],
        };

        let resp = core.sync(&req);
        assert_eq!(resp.stage, 3);
        assert_eq!(resp.multiplier, 5);
        assert_eq!(resp.stan_orbits, 1);
        assert_eq!(resp.waymos_smashed, 6);
        assert_eq!(resp.trees_smashed, 7);
        assert!(resp.score > 10_000);

        let reset = core.reset();
        assert_eq!(reset.score, 0);
        assert_eq!(reset.stage, 0);
        assert_eq!(reset.combo, 0);
    }
}

