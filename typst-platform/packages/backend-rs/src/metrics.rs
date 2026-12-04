use prometheus::{
    Encoder, HistogramOpts, HistogramVec, IntCounter, IntCounterVec, IntGauge, Opts, Registry,
    TextEncoder,
};
use std::sync::atomic::{AtomicUsize, Ordering};

pub struct Metrics {
    pub registry: Registry,
    pub http_requests: IntCounterVec,
    pub http_duration_seconds: HistogramVec,
    pub http_in_flight: AtomicUsize,
    pub http_shed_total: IntCounter,
    pub ws_connections_active: IntGauge,
    pub ws_messages_total: IntCounter,
    pub projects_total: IntGauge,
    pub docs_in_memory: IntGauge,
    pub db_queries_total: IntCounter,
    pub redis_published_total: IntCounter,
}

impl Metrics {
    pub fn new() -> Self {
        let registry = Registry::new();

        let http_requests = IntCounterVec::new(
            Opts::new("typst_http_requests_total", "Total HTTP requests handled"),
            &["method", "path", "status"],
        )
        .unwrap();

        let http_duration_seconds = HistogramVec::new(
            HistogramOpts::new(
                "typst_http_request_duration_seconds",
                "HTTP request latency distribution",
            )
            .buckets(vec![0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 1.0]),
            &["path"],
        )
        .unwrap();

        let http_shed_total = IntCounter::new(
            "typst_http_shed_total",
            "Total requests rejected with 503 due to in-flight cap",
        )
        .unwrap();

        let ws_connections_active = IntGauge::new(
            "typst_ws_connections_active",
            "Active editor/v3 WebSocket connections",
        )
        .unwrap();

        let ws_messages_total = IntCounter::new(
            "typst_ws_messages_total",
            "Total WebSocket frames processed",
        )
        .unwrap();

        let projects_total =
            IntGauge::new("typst_projects_total", "Total projects tracked").unwrap();
        let docs_in_memory = IntGauge::new(
            "typst_docs_in_memory",
            "Active Yjs documents currently in RAM",
        )
        .unwrap();
        let db_queries_total =
            IntCounter::new("typst_db_queries_total", "Total SQL queries executed").unwrap();
        let redis_published_total = IntCounter::new(
            "typst_redis_published_total",
            "Total realtime broadcasts published to Redis",
        )
        .unwrap();

        registry.register(Box::new(http_requests.clone())).unwrap();
        registry
            .register(Box::new(http_duration_seconds.clone()))
            .unwrap();
        registry.register(Box::new(http_shed_total.clone())).unwrap();
        registry
            .register(Box::new(ws_connections_active.clone()))
            .unwrap();
        registry
            .register(Box::new(ws_messages_total.clone()))
            .unwrap();
        registry.register(Box::new(projects_total.clone())).unwrap();
        registry.register(Box::new(docs_in_memory.clone())).unwrap();
        registry
            .register(Box::new(db_queries_total.clone()))
            .unwrap();
        registry
            .register(Box::new(redis_published_total.clone()))
            .unwrap();

        Self {
            registry,
            http_requests,
            http_duration_seconds,
            http_in_flight: AtomicUsize::new(0),
            http_shed_total,
            ws_connections_active,
            ws_messages_total,
            projects_total,
            docs_in_memory,
            db_queries_total,
            redis_published_total,
        }
    }

    pub fn in_flight(&self) -> usize {
        self.http_in_flight.load(Ordering::Relaxed)
    }

    pub fn render_prometheus(&self) -> String {
        let metric_families = self.registry.gather();
        let encoder = TextEncoder::new();
        let mut buf = Vec::with_capacity(4096);
        let _ = encoder.encode(&metric_families, &mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    }
}
