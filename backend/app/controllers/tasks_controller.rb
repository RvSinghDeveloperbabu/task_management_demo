class TasksController < ApplicationController
  DEFAULT_PER_PAGE = 10
  MAX_PER_PAGE = 100

  # GET /api/tasks?page=1&per_page=10&status=pending&q=report
  def index
    scope = filtered_tasks
    total = scope.count
    total_pages = [(total.to_f / per_page).ceil, 1].max
    # Clamp so a very large or negative page number cannot break the query.
    page = params[:page].to_s.to_i.clamp(1, total_pages)

    tasks = scope.order(created_at: :desc, id: :desc)
                 .offset((page - 1) * per_page)
                 .limit(per_page)

    render json: {
      tasks: tasks.map { |task| serialize(task) },
      meta: { page: page, per_page: per_page, total: total, total_pages: total_pages }
    }
  end

  def create
    task = Task.new(task_params)

    if task.save
      # The slow work happens in a Sidekiq worker, not in the web request.
      TaskProcessorJob.perform_async(task.id)
      render json: serialize(task), status: :created
    else
      render json: { errors: task.errors.full_messages }, status: :unprocessable_entity
    end
  end

  def destroy
    Task.find(params[:id]).destroy!
    head :no_content
  end

  private

  def filtered_tasks
    scope = Task.all

    status = params[:status].to_s
    scope = scope.where(status: status) if Task::STATUSES.include?(status)

    query = params[:q].to_s.delete("\u0000").strip
    if query.present?
      # Bound parameter, with % and _ escaped so they are matched literally.
      scope = scope.where("title ILIKE ?", "%#{Task.sanitize_sql_like(query)}%")
    end

    scope
  end

  def per_page
    requested = params[:per_page].to_s.to_i
    requested.positive? ? [requested, MAX_PER_PAGE].min : DEFAULT_PER_PAGE
  end

  def task_params
    params.require(:task).permit(:title, :sleep_seconds)
  end

  def serialize(task)
    task.as_json(only: %i[id title status sleep_seconds result processed_at created_at])
  end
end
